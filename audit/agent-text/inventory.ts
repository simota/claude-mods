// Inventory of agent-facing text in this repository: every file (and README section) a coding
// agent or a shipped mod's model call can receive, with hash, UTF-8 bytes, load path and scope.
// Usage: bun run audit/agent-text/inventory.ts [repo-root] > inventory.json
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? join(import.meta.dir, '../..'))
const files = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root }).stdout.toString().split('\0').filter(Boolean)
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

type Entry = {
  id: string; path: string; section?: string; sha256: string; bytes: number
  scope: 'target' | 'out-of-scope'; reason: string; load: string; refsTo: string[]; refsFrom: string[]
}
const entries: Entry[] = []

// Files that a coding agent host injects automatically when present. None exist at the audited base.
const autoInjected = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules', '.windsurfrules',
  '.github/copilot-instructions.md', '.claude', '.cursor', '.agents', '.codex']
const autoInjection = Object.fromEntries(autoInjected.map(p => [p, existsSync(join(root, p)) ? 'present' : 'absent']))
const nestedInstructionFiles = files.filter(f => /(^|\/)(CLAUDE|AGENTS|GEMINI)(\.local)?\.md$|\.mdc$|(^|\/)\.cursor\/|(^|\/)SKILL\.md$|(^|\/)\.claude\//.test(f))

const linkTargets = (text: string) => [...text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)|`(\.genius\/[^`]+|scripts\/[^`]+)`/g)]
  .map(m => (m[1] ?? m[2] ?? '').replace(/^\.\//, '')).filter(t => t !== '' && !/^https?:/.test(t))

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`)
  if (start < 0) return ''
  const next = text.indexOf('\n## ', start + heading.length + 2)
  return text.slice(start + 1, next < 0 ? undefined : next + 1)
}

function add(e: Omit<Entry, 'sha256' | 'bytes' | 'refsTo' | 'refsFrom'>, text: string) {
  entries.push({ ...e, sha256: sha(text), bytes: bytes(text), refsTo: [...new Set(linkTargets(text))], refsFrom: [] })
}

for (const path of files) {
  if (!/\.(md|mdc)$/.test(path)) continue
  const text = readFileSync(join(root, path), 'utf8')
  if (path === 'README.md' || path === 'README.ja.md') {
    const dev = path === 'README.md' ? '## Develop' : '## 開発'
    const devText = section(text, dev)
    add({ id: `${path}#develop`, path, section: dev, scope: 'target', reason: 'Contributor/agent development instructions',
      load: 'manual read (no host auto-injection); linked from nothing, found by reading the README' }, devText)
    add({ id: `${path}#user`, path, section: 'all other sections', scope: 'out-of-scope',
      reason: 'Public user documentation of each mod (install, options, behaviour): a published contract shown on GitHub and mirrored by the site',
      load: 'manual read' }, text.replace(devText, ''))
    continue
  }
  if (path === '.genius/decisions/reliable-verification.md') {
    add({ id: path, path, scope: 'target', reason: 'Development log with agent guidance (contracts, improvement rules) for maintaining this repository',
      load: 'manual read; linked from README Develop' }, text)
    continue
  }
  if (path.startsWith('.genius/decisions/')) {
    add({ id: path, path, scope: 'out-of-scope',
      reason: 'Owner-held product decision record (status open, refute criteria judged by the owner) used by the owner\'s /genius workflow outside this repository; held constant in every condition',
      load: 'manual read; not linked from any file' }, text)
    continue
  }
  if (path.endsWith('/agent.md')) {
    add({ id: path, path, scope: 'out-of-scope',
      reason: 'Shipped runtime agent definition passed to the agy CLI by the mod; changing it changes product behaviour and cannot be evaluated without agy. Its tool restriction is now enforced by a test',
      load: 'injected into agy reviewer/designer at runtime by the mod (copied to a temp workspace)' }, text)
    continue
  }
  add({ id: path, path, scope: 'out-of-scope', reason: 'Other Markdown', load: 'manual read' }, readFileSync(join(root, path), 'utf8'))
}

// Model-facing strings in shipped code: product behaviour, covered by each mod's native tests.
const injectors = /\b(model\.(fork|complete)\(|prompt\.submit|systemPrompt|additionalContext)\b|\bcontext:/
for (const path of files.filter(f => /^mods\/[^/]+\/hooks\/.+\.(ts|tsx)$/.test(f))) {
  const text = readFileSync(join(root, path), 'utf8')
  if (!injectors.test(text)) continue
  add({ id: path, path, scope: 'out-of-scope',
    reason: 'Shipped mod code that sends text to the model at runtime (prompt context, forks, system prompt sections); product behaviour under native tests',
    load: 'runtime injection into the user\'s Claude session when the mod is installed' }, text)
}
for (const path of ['.claude-plugin/marketplace.json', ...files.filter(f => /^mods\/[^/]+\/\.claude-plugin\/plugin\.json$/.test(f))]) {
  add({ id: path, path, scope: 'out-of-scope', reason: 'Plugin metadata (name, description, options) validated by the official validator; product contract',
    load: 'read by the plugin host; descriptions may be shown to users and models' }, readFileSync(join(root, path), 'utf8'))
}
// Directive comments in development tooling: part of the shared code baseline M.
for (const path of ['scripts/check.ts', 'scripts/check-copies.sh']) {
  if (!existsSync(join(root, path))) continue
  const comments = readFileSync(join(root, path), 'utf8').split('\n').filter(l => /^\s*(\/\/|#|\*|\/\*\*)/.test(l)).join('\n')
  add({ id: `${path}#comments`, path, section: 'comments', scope: 'out-of-scope',
    reason: 'Code comments in tooling: part of the code baseline M, identical in every condition', load: 'manual read' }, comments)
}
for (const e of entries) for (const t of e.refsTo) for (const other of entries) if (other.path === t || t.startsWith(`${other.path}`)) other.refsFrom.push(e.id)

const tokensFile = join(import.meta.dir, 'tokens.json')
const tokens = existsSync(tokensFile) ? JSON.parse(readFileSync(tokensFile, 'utf8')) as Record<string, { tokens: number }> : {}
// BASE_COMMIT names the audited commit when the tree is an extracted snapshot.
const head = process.env.BASE_COMMIT ?? Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim()
console.log(JSON.stringify({
  commit: head, autoInjection, nestedInstructionFiles,
  externalInherited: 'Host (Claude Code) system prompt and tool definitions: identical in every condition, not visible as text, counted only as the run\'s fixed input',
  entries: entries.map(e => ({ ...e, tokens: tokens[e.id]?.tokens ?? null })),
  totals: {
    targetBytes: entries.filter(e => e.scope === 'target').reduce((n, e) => n + e.bytes, 0),
    outOfScopeBytes: entries.filter(e => e.scope === 'out-of-scope').reduce((n, e) => n + e.bytes, 0),
  },
}, null, 2))
