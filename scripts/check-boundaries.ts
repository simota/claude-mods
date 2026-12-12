// Structural rules the checks enforce instead of prose:
// 1. Each mod installs on its own: source in mods/<mod>/ imports only files inside that mod and
//    the host SDK ('claude-code', 'claude-code/testing'); never root tooling, another mod or a package.
// 2. No test or type check is switched off: no .skip/.only/.todo/.skipIf/.failing calls, xit/xdescribe,
//    or @ts-ignore/@ts-nocheck/@ts-expect-error directives in mods, tests, scripts or the site.
// 3. Each shipped agy agent definition grants only read-only tools.
// 4. What comments, Markdown and workflows point to exists: repository paths, and `bun run` scripts.
// Usage: bun run scripts/check-boundaries.ts [root]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

export type Violation = { file: string; rule: 'mod-import' | 'disabled-check' | 'agent-tools' | 'reference'; detail: string }

const SDK = new Set(['claude-code', 'claude-code/testing'])
const READ_ONLY_AGY_TOOLS = new Set(['read_file', 'list_dir', 'grep_search', 'find_by_name', 'finish'])
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/

function walk(directory: string): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory).flatMap(name => {
    if (name === 'node_modules' || name === 'dist' || name === '.cache') return []
    const path = join(directory, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

/**
 * Source with comment, string, template and regex literal bodies blanked to spaces (newlines and
 * offsets kept, quotes kept), and the comments themselves.
 */
export function lex(source: string): { code: string; comments: string[] } {
  const out: string[] = []
  const comments: string[] = []
  const templates: number[] = [] // brace depth at which each open template's ${ } ends
  let depth = 0
  let i = 0
  const keep = (n = 1) => { out.push(source.slice(i, i + n)); i += n }
  const blank = (n = 1) => {
    for (const c of source.slice(i, i + n)) out.push(c === '\n' ? '\n' : ' ')
    i += n
  }
  const regexAllowed = () => {
    let k = out.length - 1
    while (k >= 0 && /\s/.test(out[k]!)) k--
    if (k < 0) return true
    if (/[(,=:[!&|?{};+\-*%<>~^]/.test(out[k]!)) return true
    return /\b(return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new)$/.test(out.slice(Math.max(0, k - 10), k + 1).join(''))
  }
  const template = () => { // after a backtick, or after the } closing a ${ }
    while (i < source.length) {
      const c = source[i]!
      if (c === '\\') { blank(2); continue }
      if (c === '`') { keep(); return }
      if (c === '$' && source[i + 1] === '{') { keep(2); templates.push(depth); depth++; return }
      blank()
    }
  }
  while (i < source.length) {
    const c = source[i]!
    const next = source[i + 1]
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      const n = (end < 0 ? source.length : end) - i
      comments.push(source.slice(i, i + n))
      blank(n)
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const n = (end < 0 ? source.length : end + 2) - i
      comments.push(source.slice(i, i + n))
      blank(n)
    } else if (c === '"' || c === "'") {
      keep()
      while (i < source.length && source[i] !== c && source[i] !== '\n') blank(source[i] === '\\' ? 2 : 1)
      if (source[i] === c) keep()
    } else if (c === '`') {
      keep()
      template()
    } else if (c === '}' && templates.length > 0 && templates.at(-1) === depth - 1) {
      templates.pop()
      depth--
      keep()
      template()
    } else if (c === '/' && regexAllowed()) {
      keep()
      let inClass = false
      while (i < source.length && source[i] !== '\n') {
        const r = source[i]!
        if (r === '\\') { blank(2); continue }
        if (r === '[') inClass = true
        else if (r === ']') inClass = false
        else if (r === '/' && !inClass) break
        blank()
      }
      if (source[i] === '/') keep()
    } else {
      if (c === '{') depth++
      if (c === '}') depth--
      keep()
    }
  }
  return { code: out.join(''), comments }
}

/** Module specifiers a file imports, read from code positions only (never from strings or comments). */
export function importsOf(source: string): string[] {
  const { code } = lex(source)
  const found: string[] = []
  const statement = /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"])|\bimport\s*(['"])|\b(?:import|require)\s*\(\s*(['"])/g
  for (const m of code.matchAll(statement)) {
    const open = m.index + m[0].length // just after the opening quote
    const close = code.indexOf(m[1] ?? m[2] ?? m[3]!, open)
    if (close > open - 1) found.push(source.slice(open, close))
  }
  return found
}

const DISABLED_CALL = /(?:\b(?:test|it|describe|bench)\s*\.\s*(?:skip|only|todo|skipIf|failing|if)\b|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\()/
const DISABLED_DIRECTIVE = /^(?:\/\/+|\/\*+)\s*@ts-(?:ignore|nocheck|expect-error)\b/

export function check(root: string): Violation[] {
  const violations: Violation[] = []
  const mods = existsSync(join(root, 'mods')) ? readdirSync(join(root, 'mods')).filter(m => statSync(join(root, 'mods', m)).isDirectory()) : []
  for (const mod of mods) {
    const modRoot = join(root, 'mods', mod)
    for (const file of walk(modRoot).filter(f => SOURCE.test(f))) {
      for (const specifier of importsOf(readFileSync(file, 'utf8'))) {
        if (SDK.has(specifier)) continue
        if (!specifier.startsWith('.')) {
          violations.push({ file: relative(root, file), rule: 'mod-import', detail: `'${specifier}' is not the host SDK; a mod may import only its own files and 'claude-code'` })
          continue
        }
        const target = resolve(dirname(file), specifier)
        if (relative(modRoot, target).startsWith('..')) {
          violations.push({ file: relative(root, file), rule: 'mod-import', detail: `'${specifier}' leaves mods/${mod}/; copy the helper into the mod and add the copy to its group in scripts/copies.ts` })
        }
      }
    }
    for (const file of walk(join(modRoot, 'agy'))) {
      if (!file.endsWith('agent.md')) continue
      const frontmatter = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, 'utf8'))?.[1] ?? ''
      const tools = /^tools:\n((?:[ \t]+-.*\n?)*)/m.exec(frontmatter)?.[1]?.split('\n').map(l => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean)
      if (tools === undefined || tools.length === 0) {
        violations.push({ file: relative(root, file), rule: 'agent-tools', detail: 'no explicit tools list; the agent would get every tool' })
        continue
      }
      for (const tool of tools) if (!READ_ONLY_AGY_TOOLS.has(tool)) {
        violations.push({ file: relative(root, file), rule: 'agent-tools', detail: `'${tool}' is not a read-only tool (${[...READ_ONLY_AGY_TOOLS].join(', ')})` })
      }
    }
  }
  const sourceTrees = [join(root, 'mods'), join(root, 'tests'), join(root, 'scripts'), join(root, 'site/src'), join(root, 'site/scripts')]
  for (const file of sourceTrees.flatMap(walk).filter(f => SOURCE.test(f))) {
    const { code, comments } = lex(readFileSync(file, 'utf8'))
    const lines = code.split('\n')
    lines.forEach((line, index) => {
      const hit = DISABLED_CALL.exec(line)
      if (hit) violations.push({ file: `${relative(root, file)}:${index + 1}`, rule: 'disabled-check', detail: `'${hit[0].trim()}' switches a test off or narrows the run; fix or delete the test instead` })
    })
    for (const comment of comments) {
      const hit = DISABLED_DIRECTIVE.exec(comment)
      if (hit) violations.push({ file: relative(root, file), rule: 'disabled-check', detail: `'${hit[0]}' suppresses a type error; fix the type instead` })
    }
  }
  violations.push(...references(root, sourceTrees))
  return violations
}

const REPO_PATH = /(?<![\w./@~:-])((?:mods|tests|scripts|site|audit|\.genius|\.github)\/[\w.@/-]*[\w/])/g
const BUN_RUN = /\bbun run ([\w:./-]+)/g

/** Repository paths and `bun run` targets named in comments, Markdown and workflows that do not exist. */
function references(root: string, sourceTrees: string[]): Violation[] {
  const violations: Violation[] = []
  const manifest = join(root, 'package.json')
  const scripts = new Set(existsSync(manifest) ? Object.keys((JSON.parse(readFileSync(manifest, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {}) : [])
  // Build outputs (directories a .gitignore names, like site/dist) are absent from a clean checkout.
  const outputs = ['', ...walk(root).filter(f => f.endsWith('/.gitignore')).map(f => relative(root, dirname(f)))].flatMap(directory => {
    const ignore = join(root, directory, '.gitignore')
    if (!existsSync(ignore)) return []
    return readFileSync(ignore, 'utf8').split('\n').map(line => line.trim()).filter(line => /^[\w.-]+\/$/.test(line)).map(line => join(directory, line))
  })
  let bases = ['']
  const exists = (path: string) => outputs.some(output => `${path.replace(/\/$/, '')}/`.startsWith(output)) ||
    bases.some(base => existsSync(join(root, base, path.replace(/\/$/, ''))))
  const scan = (file: string, texts: string[], runs: boolean) => {
    for (const text of texts) {
      for (const [, path] of text.matchAll(REPO_PATH)) {
        if (!exists(path!)) violations.push({ file: relative(root, file), rule: 'reference', detail: `'${path}' does not exist; point to what replaced it or drop the reference` })
      }
      if (!runs) continue
      for (const [, target] of text.matchAll(BUN_RUN)) {
        if (!scripts.has(target!) && !exists(target!)) violations.push({ file: relative(root, file), rule: 'reference', detail: `'bun run ${target}' is neither a package.json script nor a file` })
      }
    }
  }
  for (const file of sourceTrees.flatMap(walk).filter(f => SOURCE.test(f) && !relative(root, f).startsWith('tests/fixtures/'))) {
    const relativePath = relative(root, file)
    scan(file, lex(readFileSync(file, 'utf8')).comments, !relativePath.startsWith('mods/'))
  }
  const documents = ['README.md', 'README.ja.md', ...walk(join(root, '.genius')).map(f => relative(root, f)), ...walk(join(root, '.github')).map(f => relative(root, f))]
  for (const document of documents.filter(d => /\.(md|ya?ml)$/.test(d) && existsSync(join(root, d)))) {
    const text = readFileSync(join(root, document), 'utf8')
    bases = ['', ...[...text.matchAll(/working-directory:\s*(\S+)/g)].map(m => m[1]!)]
    const links = [...text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)].map(m => m[1]!)
    for (const link of links) if (!existsSync(resolve(root, dirname(document), link))) violations.push({ file: document, rule: 'reference', detail: `link '${link}' does not exist` })
    scan(join(root, document), [text], true)
  }
  bases = ['']
  return violations
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? join(import.meta.dir, '..'))
  const violations = check(root)
  for (const v of violations) console.error(`check-boundaries: ${v.rule}: ${v.file}: ${v.detail}`)
  console.log(`check-boundaries: ${violations.length} violation(s)`)
  process.exitCode = violations.length === 0 ? 0 : 1
}
