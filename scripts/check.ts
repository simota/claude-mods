import { createHash } from 'node:crypto'
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const fresh = args.includes('--fresh')
const positional = args.filter(arg => arg !== '--fresh')
const mode = positional[0] ?? 'all'
if (!['all', 'validate', 'test'].includes(mode) || args.some(arg => arg.startsWith('-') && arg !== '--fresh')) {
  throw new Error('Usage: bun run scripts/check.ts [all|validate|test] [--fresh] [mod ...]')
}

type Manifest = { name: string; types?: string; dependencies?: string[] }
const available = readdirSync(join(root, 'mods')).filter(name => existsSync(join(root, 'mods', name, '.claude-plugin/plugin.json'))).sort()
const requested = positional.slice(1).map(name => name.replace(/^mods\//, '').replace(/\/$/, ''))
for (const name of requested) {
  if (['all', 'validate', 'test'].includes(name)) throw new Error(`'${name}' after the mode is read as a mod name. Use bun run validate <mod>, bun run test:mods <mod> or bun run check <mod>.`)
  if (!available.includes(name)) throw new Error(`Unknown mod: ${name}. Mods: ${available.join(' ')}`)
}
const selected = requested.length === 0 ? available : [...new Set(requested)]
const cli = join(root, 'node_modules/.bin/claude')
if (!existsSync(cli)) throw new Error('Run bun install --frozen-lockfile before checking mods.')

// The toolchain the checks were verified with; a mismatch stops before any result is produced.
function preflight(): string[] {
  const problems: string[] = []
  const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim()
  if (Bun.version !== pinned) problems.push(`Bun ${Bun.version} runs this check; .bun-version pins ${pinned}`)
  const node = Bun.which('node') === null ? undefined : Bun.spawnSync(['node', '--version']).stdout.toString().trim()
  const engines = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { engines: { node: string } }).engines.node
  const minimum = Number(/^>=(\d+)/.exec(engines)?.[1])
  if (node === undefined) problems.push('node is not on PATH')
  else if (!(Number(/^v(\d+)/.exec(node)?.[1]) >= minimum)) problems.push(`node ${node} is older than package.json engines ${engines}`)
  for (const tool of ['git', 'bash']) if (Bun.which(tool) === null) problems.push(`${tool} is not on PATH`)
  return problems
}
const problems = preflight()
if (problems.length > 0) throw new Error(`Toolchain preflight failed:\n- ${problems.join('\n- ')}`)

const cache = join(root, '.cache')
mkdirSync(cache, { recursive: true })
const runDir = mkdtempSync(join(cache, 'check-'))
const temporary = join(runDir, 'tmp')
const config = join(runDir, 'claude-config')
mkdirSync(temporary)
mkdirSync(config)

// Native tests use the official engine, with no user plugin installation or
// nonessential network traffic. A workspace temp also works in restricted CI.
// https://code.claude.com/docs/en/env-vars
const env = {
  ...process.env,
  TMPDIR: temporary,
  CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
}

type Result = { check: string; exitCode: number; seconds: number; startedMs?: number; endedMs?: number; log?: string; passed?: number; failed?: number; reused?: true }
const origin = performance.now()
const results: Result[] = []

// A check that passed is not run again while its inputs are byte-identical: the files it reads
// (the mod and the mods it depends on, or the whole tree for root checks) and the toolchain.
// Failures are never reused; --fresh runs everything.
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
function treeFiles(): string[] {
  if (existsSync(join(root, '.git'))) {
    const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root })
    if (listed.exitCode === 0) return [...new Set(listed.stdout.toString().split('\0').filter(Boolean))].filter(file => existsSync(join(root, file))).sort()
  }
  const found: string[] = []
  const walk = (directory: string) => {
    for (const name of readdirSync(join(root, directory))) {
      const path = directory === '' ? name : `${directory}/${name}`
      if (['.git', '.cache', 'node_modules'].includes(name)) continue
      if (lstatSync(join(root, path)).isDirectory()) walk(path)
      else found.push(path)
    }
  }
  walk('')
  return found.sort()
}
const files = treeFiles().flatMap(path => {
  const stat = lstatSync(join(root, path))
  return stat.isFile() ? [`${path}\0${sha(readFileSync(join(root, path)))}`] : stat.isSymbolicLink() ? [`${path}\0->${readlinkSync(join(root, path))}`] : []
})
const cliVersion = (JSON.parse(readFileSync(join(root, 'node_modules/@anthropic-ai/claude-code/package.json'), 'utf8')) as { version: string }).version
const toolchain = sha([Bun.version, process.platform, process.arch, cliVersion, ...['package.json', 'bun.lock', '.bun-version', 'scripts/check.ts']
  .map(path => existsSync(join(root, path)) ? sha(readFileSync(join(root, path))) : '-')].join('\n'))
const treeKey = sha(files.join('\n'))
const cacheDir = join(root, '.cache/check-passed')
function chosenFiles(prefixes?: string[]): string[] {
  return prefixes === undefined ? files : files.filter(entry => prefixes.some(prefix => entry.startsWith(prefix)))
}
function inputsKey(check: string, prefixes?: string[]): string {
  return sha([check, toolchain, ...chosenFiles(prefixes)].join('\n'))
}
/** Environment variables the check's input files read that are set: their values can point outside the tree, so the check is not reused. */
function setEnvironment(prefixes?: string[]): string[] {
  const names = new Set<string>()
  for (const entry of chosenFiles(prefixes)) {
    const path = entry.slice(0, entry.indexOf('\0'))
    if (!/\.(ts|tsx|js|mjs|cjs|sh)$/.test(path)) continue
    for (const [, name] of readFileSync(join(root, path), 'utf8').matchAll(/\b(?:process\.env|Bun\.env)\.([A-Z_][A-Z0-9_]*)/g)) names.add(name!)
  }
  return [...names].filter(name => (process.env[name] ?? '') !== '').sort()
}

function diagnostics(log: string): string {
  try {
    const report = JSON.parse(log)
    const parts = [report.manifest, ...(report.contents ?? [])]
    return parts.flatMap(part => (part?.errors ?? []).concat(part?.warnings ?? []).map((issue: { path: string; message: string }) => `${part.file}: ${issue.path}: ${issue.message}`)).join('\n')
  } catch {
    return log.split('\n').slice(-35).join('\n')
  }
}

// A failed test's error is printed either above its `(fail)` line (bun test) or indented below it
// (claude plugin test); keep those blocks instead of the passing tail.
function failedTests(log: string): string {
  const lines = log.split('\n')
  const kept: string[] = []
  let blockStart = 0
  lines.forEach((line, index) => {
    if (!/^\((pass|fail|skip|todo)\)/.test(line)) return
    if (line.startsWith('(fail)')) {
      let end = index + 1
      while (end < lines.length && /^\s/.test(lines[end]!)) end++
      kept.push(...lines.slice(blockStart, end).filter(text => text.trim() !== ''))
    }
    blockStart = index + 1
    while (blockStart < lines.length && /^\s/.test(lines[blockStart]!)) blockStart++
  })
  if (kept.length === 0) return lines.slice(-35).join('\n')
  return kept.length > 80 ? [...kept.slice(0, 80), `… ${kept.length - 80} more lines in the log`].join('\n') : kept.join('\n')
}

/** `state` is what the check reads besides its files: a pass is reused only while that is the same too. */
async function run(check: string, command: string[] | (() => string[]), testRun = false, inputs?: string[], state = ''): Promise<void> {
  const key = inputsKey(`${check}${state}`, inputs)
  const stamp = join(cacheDir, key)
  const overrides = setEnvironment(inputs)
  if (!fresh && overrides.length === 0 && existsSync(stamp)) {
    const previous = JSON.parse(readFileSync(stamp, 'utf8')) as Result
    results.push({ check, exitCode: 0, seconds: 0, passed: previous.passed, failed: previous.failed, reused: true })
    writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify({ tree: treeKey, results }, null, 2)}\n`)
    return
  }
  const log = join(runDir, `${check.replaceAll('/', '-')}.log`)
  const fd = openSync(log, 'w')
  const start = performance.now()
  let exitCode: number
  try {
    // Each check gets its own temp and engine config, so checks running side by side share no state.
    const own = mkdtempSync(join(temporary, 'job-'))
    mkdirSync(join(own, 'tmp'))
    mkdirSync(join(own, 'config'))
    const child = Bun.spawn(typeof command === 'function' ? command() : command, { cwd: root, env: { ...env, TMPDIR: join(own, 'tmp'), CLAUDE_CONFIG_DIR: join(own, 'config') }, stdout: fd, stderr: fd })
    exitCode = await child.exited
  } finally {
    closeSync(fd)
  }
  const output = readFileSync(log, 'utf8')
  const counts = testRun ? {
    passed: Number(/^\s*(\d+) pass\s*$/m.exec(output)?.[1] ?? 0),
    failed: Number(/^\s*(\d+) fail\s*$/m.exec(output)?.[1] ?? 0),
  } : {}
  if (testRun && ((counts.passed ?? 0) + (counts.failed ?? 0) === 0 || (counts.failed ?? 0) > 0)) exitCode = 1
  const ended = performance.now()
  const result = { check, exitCode, seconds: Math.round((ended - start) / 10) / 100, startedMs: Math.round(start - origin), endedMs: Math.round(ended - origin), log: relative(root, log), ...counts }
  results.push(result)
  writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify({ tree: treeKey, results }, null, 2)}\n`)
  if (exitCode === 0) {
    if (overrides.length === 0) {
      mkdirSync(cacheDir, { recursive: true })
      writeFileSync(stamp, JSON.stringify(result))
    }
    return
  }
  // A failure with the same inputs takes back an earlier pass, so the next run checks again.
  rmSync(stamp, { force: true })
  console.log(`FAIL ${check}${testRun ? ` (${counts.passed} pass, ${counts.failed} fail)` : ''} [${result.seconds}s] log: ${result.log}`)
  console.log(`${(testRun ? failedTests(output) : diagnostics(output)) || '(no output)'}\n`)
}

/** Where this branch left origin/main: what the versions check compares with, which moves without any file changing. */
function baseCommit(): string {
  const found = Bun.spawnSync(['git', 'merge-base', 'origin/main', 'HEAD'], { cwd: root, stderr: 'ignore' })
  return found.exitCode === 0 ? found.stdout.toString().trim() : 'unknown'
}

function manifestOf(name: string): Manifest {
  return JSON.parse(readFileSync(join(root, 'mods', name, '.claude-plugin/plugin.json'), 'utf8'))
}

/** The mod and every mod it depends on, directly or not: what its validate, types and test checks read. */
function modInputs(name: string, seen = new Set<string>()): string[] {
  if (!seen.has(name)) {
    seen.add(name)
    if (available.includes(name)) for (const dependency of manifestOf(name).dependencies ?? []) modInputs(dependency, seen)
  }
  return [...seen].map(mod => `mods/${mod}/`)
}

/**
 * The CLI skips typechecking a mod with dependencies: their installed type links
 * lie outside the mod's validation root. Validate the real manifest first, then
 * typecheck an isolated copy with the actual dependency contracts inlined.
 * Source code and declaration shapes are unchanged; no SDK stubs or casts.
 */
function withDependencyTypes(name: string): string | undefined {
  const manifest = manifestOf(name)
  if (!manifest.dependencies?.length) return undefined
  const names = new Set<string>()
  const visiting = new Set<string>()
  function visit(dependency: string): void {
    if (visiting.has(dependency)) throw new Error(`Cyclic type dependency: ${dependency}`)
    if (names.has(dependency)) return
    if (!available.includes(dependency)) throw new Error(`${name}: missing local dependency ${dependency}`)
    visiting.add(dependency)
    for (const nested of manifestOf(dependency).dependencies ?? []) visit(nested)
    visiting.delete(dependency)
    names.add(dependency)
  }
  visit(name)
  const aliases = new Map<string, string>()
  const declarations: string[] = []
  for (const dependency of names) {
    const typePath = manifestOf(dependency).types
    if (typePath === undefined) continue
    const directory = join(root, 'mods', dependency)
    const file = resolve(directory, typePath)
    if (relative(directory, file).startsWith('..')) throw new Error(`${dependency}: type contract is outside its mod`)
    const content = readFileSync(file, 'utf8')
    for (const [, alias] of content.matchAll(/\bexport\s+type\s+(\w+)/g)) {
      if (alias === undefined) continue
      if (aliases.has(alias)) throw new Error(`Dependency type name collision: ${alias} in ${aliases.get(alias)} and ${dependency}`)
      aliases.set(alias, dependency)
    }
    declarations.push(`// Actual contract: mods/${dependency}/${typePath}\n${content}`)
  }
  const staged = join(runDir, 'typecheck', name)
  cpSync(join(root, 'mods', name), staged, { recursive: true })
  // The shipped manifest is never edited. Only this self-contained typecheck
  // target omits runtime ordering metadata to make the CLI check its types.
  const { dependencies: _, ...standalone } = manifest
  const types = manifest.types ?? './types/index.d.ts'
  const typeFile = resolve(staged, types)
  mkdirSync(dirname(typeFile), { recursive: true })
  writeFileSync(typeFile, `${declarations.join('\n\n')}\n`)
  writeFileSync(join(staged, '.claude-plugin/plugin.json'), `${JSON.stringify({ ...standalone, types }, null, 2)}\n`)
  return staged
}

const scope = mode === 'all' && requested.length === 0 ? 'full' : 'partial'
console.log(`Checking ${scope === 'full' ? 'everything' : `${mode} for ${selected.join(', ')}`}${fresh ? ' (--fresh: nothing reused)' : ''}; only failures are printed.`)
try {
  // Checks without timing assertions run side by side. Mod suites hold wall-clock performance gates and
  // the portable tests run mod suites of their own, so those run afterwards one at a time, alone.
  const parallel: (() => Promise<void>)[] = []
  if (mode === 'all') {
    // A root target validates the marketplace's local sources as well as its manifest.
    parallel.push(
      () => run('marketplace', [cli, 'plugin', 'validate', '.', '--strict', '--json']),
      () => run('copies', [process.execPath, 'run', 'scripts/copies.ts']),
      () => run('versions', [process.execPath, 'run', 'scripts/versions.ts'], false, undefined, ` since ${baseCommit()}`),
      () => run('boundaries', [process.execPath, 'run', 'scripts/check-boundaries.ts']),
      () => run('tooling-types', [join(root, 'node_modules/.bin/tsc'), '--noEmit', '-p', 'tsconfig.json']),
      () => run('site-types', [join(root, 'node_modules/.bin/tsc'), '--noEmit', '-p', 'site/tsconfig.json']),
      () => run('site-build', [process.execPath, 'run', 'site/scripts/build.ts']),
    )
  }
  if (mode !== 'test') for (const name of selected) {
    parallel.push(() => run(`validate/${name}`, [cli, 'plugin', 'validate', `mods/${name}`, '--strict', '--json'], false, modInputs(name)))
    if (manifestOf(name).dependencies?.length) {
      parallel.push(() => run(`types/${name}`, () => [cli, 'plugin', 'validate', withDependencyTypes(name)!, '--strict', '--json'], false, modInputs(name)))
    }
  }
  const queue = [...parallel]
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), queue.length) }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) await job()
  }))
  // Do not retry or relax a failed gate.
  if (mode === 'all') await run('portable', [process.execPath, 'test', './tests/'], true)
  if (mode !== 'validate') for (const name of selected) await run(`test/${name}`, [cli, 'plugin', 'test', `mods/${name}`], true, modInputs(name))
} finally {
  rmSync(temporary, { recursive: true, force: true })
  rmSync(config, { recursive: true, force: true })
  rmSync(join(runDir, 'typecheck'), { recursive: true, force: true })
  console.log(`Reports: ${relative(root, runDir)}`)
}
const failed = results.filter(result => result.exitCode !== 0)
const reused = results.filter(result => result.reused).length
console.log(`${failed.length === 0 ? 'PASS' : 'FAIL'} ${results.length - failed.length}/${results.length} checks passed` +
  ` (${results.length - reused} ran, ${reused} reused: inputs unchanged since they passed; tree ${treeKey.slice(0, 12)})`)
if (failed.length > 0) console.log(`Failed: ${failed.map(result => result.check).join(', ')}`)
if (scope === 'partial') console.log(`Not a full check: ${mode === 'all' ? '' : `only ${mode}, `}${selected.length} of ${available.length} mods. Run bun run check before calling the work done.`)
process.exitCode = failed.length === 0 ? 0 : 1
