import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mode = process.argv[2] ?? 'all'
if (!['all', 'validate', 'test'].includes(mode)) throw new Error('Usage: bun run scripts/check.ts [all|validate|test] [mod ...]')

type Manifest = { name: string; types?: string; dependencies?: string[] }
const available = readdirSync(join(root, 'mods')).filter(name => existsSync(join(root, 'mods', name, '.claude-plugin/plugin.json'))).sort()
const requested = process.argv.slice(3).map(name => name.replace(/^mods\//, '').replace(/\/$/, ''))
for (const name of requested) if (!available.includes(name)) throw new Error(`Unknown mod: ${name}`)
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

type Result = { check: string; exitCode: number; seconds: number; log: string; passed?: number; failed?: number }
const results: Result[] = []

function diagnostics(log: string): string {
  try {
    const report = JSON.parse(log)
    const parts = [report.manifest, ...(report.contents ?? [])]
    return parts.flatMap(part => (part?.errors ?? []).concat(part?.warnings ?? []).map((issue: { path: string; message: string }) => `${part.file}: ${issue.path}: ${issue.message}`)).join('\n')
  } catch {
    return log.split('\n').slice(-35).join('\n')
  }
}

async function run(check: string, argv: string[], nativeTests = false): Promise<void> {
  const log = join(runDir, `${check.replaceAll('/', '-')}.log`)
  const fd = openSync(log, 'w')
  const start = performance.now()
  let exitCode: number
  try {
    const child = Bun.spawn(argv, { cwd: root, env, stdout: fd, stderr: fd })
    exitCode = await child.exited
  } finally {
    closeSync(fd)
  }
  const output = readFileSync(log, 'utf8')
  const counts = nativeTests ? {
    passed: Number(/^\s*(\d+) pass\s*$/m.exec(output)?.[1] ?? 0),
    failed: Number(/^\s*(\d+) fail\s*$/m.exec(output)?.[1] ?? 0),
  } : {}
  if (nativeTests && ((counts.passed ?? 0) + (counts.failed ?? 0) === 0 || (counts.failed ?? 0) > 0)) exitCode = 1
  const result = { check, exitCode, seconds: Math.round((performance.now() - start) / 10) / 100, log: relative(root, log), ...counts }
  results.push(result)
  writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify(results, null, 2)}\n`)
  console.log(`${exitCode === 0 ? 'PASS' : 'FAIL'} ${check}${nativeTests ? ` (${counts.passed} pass, ${counts.failed} fail)` : ''} [${result.seconds}s]`)
  if (exitCode !== 0) console.error(diagnostics(output) || `See ${relative(root, log)}`)
}

function manifestOf(name: string): Manifest {
  return JSON.parse(readFileSync(join(root, 'mods', name, '.claude-plugin/plugin.json'), 'utf8'))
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

try {
  if (mode === 'all') {
    // A root target validates the marketplace's local sources as well as its manifest.
    await run('marketplace', [cli, 'plugin', 'validate', '.', '--strict', '--json'])
    await run('copies', ['sh', 'scripts/check-copies.sh'])
    await run('boundaries', [process.execPath, 'run', 'scripts/check-boundaries.ts'])
    await run('tooling-types', [join(root, 'node_modules/.bin/tsc'), '--noEmit', '-p', 'tsconfig.json'])
    await run('site-types', [join(root, 'node_modules/.bin/tsc'), '--noEmit', '-p', 'site/tsconfig.json'])
    await run('portable', [process.execPath, 'test', './tests/'])
    await run('site-build', [process.execPath, 'run', 'site/scripts/build.ts'])
  }
  // Sequential execution keeps the existing wall-clock performance gates from
  // competing with other mod suites. Do not retry or relax a failed gate.
  for (const name of selected) {
    if (mode !== 'test') {
      await run(`validate/${name}`, [cli, 'plugin', 'validate', `mods/${name}`, '--strict', '--json'])
      const staged = withDependencyTypes(name)
      if (staged !== undefined) await run(`types/${name}`, [cli, 'plugin', 'validate', staged, '--strict', '--json'])
    }
    if (mode !== 'validate') await run(`test/${name}`, [cli, 'plugin', 'test', `mods/${name}`], true)
  }
} finally {
  rmSync(temporary, { recursive: true, force: true })
  rmSync(config, { recursive: true, force: true })
  rmSync(join(runDir, 'typecheck'), { recursive: true, force: true })
  console.log(`Reports: ${relative(root, runDir)}`)
}
const failed = results.filter(result => result.exitCode !== 0)
console.log(`${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length === 0 ? 0 : 1
