// Mods share no code, so a few files are kept as identical copies in several mods.
// `bun run scripts/copies.ts` checks them; `--sync` copies the one edited file of each group over the others.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const GROUPS: readonly (readonly string[])[] = [
  ['mods/done-gate/hooks/shell.ts', 'mods/zukan/hooks/shell.ts', 'mods/hit-rate/hooks/shell.ts', 'mods/kachi/hooks/shell.ts'],
  ['mods/done-gate/hooks/execution.ts', 'mods/hit-rate/hooks/execution.ts', 'mods/kachi/hooks/execution.ts'],
  ['mods/zukan/hooks/mask.ts', 'mods/sandbox-lens/hooks/mask.ts', 'mods/side-effect-ledger/hooks/mask.ts', 'mods/artifact-shelf/hooks/mask.ts', 'mods/browser-cam/hooks/mask.ts',
    'mods/stack-dock/hooks/mask.ts', 'mods/rule-promote/hooks/mask.ts', 'mods/handoff/hooks/mask.ts', 'mods/hit-rate/hooks/mask.ts'],
  ['mods/zukan/tests/credential-cases.ts', 'mods/artifact-shelf/tests/credential-cases.ts', 'mods/stack-dock/tests/credential-cases.ts', 'mods/journey-trace/tests/credential-cases.ts'],
  ['mods/review-mods/hooks/fingerprint.ts', 'mods/ci-rehearsal/hooks/fingerprint.ts', 'mods/defense-debate/hooks/fingerprint.ts'],
  ['mods/rule-promote/hooks/store.ts', 'mods/hit-rate/hooks/store.ts', 'mods/loopback/hooks/store.ts', 'mods/todo-agent/hooks/store.ts'],
]

type Outcome = { ok: boolean; lines: string[] }

/** The file's content at HEAD, or undefined when it is not tracked there (or this is not a git checkout). */
function atHead(root: string, path: string): string | undefined {
  const shown = Bun.spawnSync(['git', 'show', `HEAD:${path}`], { cwd: root, stderr: 'ignore' })
  return shown.exitCode === 0 ? shown.stdout.toString() : undefined
}

export function checkCopies(root: string): Outcome {
  const lines: string[] = []
  for (const group of GROUPS) {
    const present = group.filter(path => existsSync(join(root, path)))
    const missing = group.filter(path => !present.includes(path))
    const contents = new Set(present.map(path => readFileSync(join(root, path), 'utf8')))
    if (missing.length === 0 && contents.size <= 1) continue
    const state = [...missing.map(path => `${path} is missing`), ...(contents.size > 1 ? [`its files differ`] : [])]
    lines.push(`copies: ${state.join('; ')} (group: ${group.join(' ')}).`)
  }
  if (lines.length > 0) lines.push('Edit one file of a group, then run `bun run sync:copies`: it copies the edited file over the rest of its group.')
  return { ok: lines.length === 0, lines }
}

/**
 * Brings each group back to one content. The source is the group's file that differs from HEAD (several
 * files edited identically count as one edit); with none edited, the group's first file. Files edited in
 * different ways are never overwritten: the group is left as it is and named.
 */
export function syncCopies(root: string): Outcome {
  const lines: string[] = []
  let ok = true
  for (const group of GROUPS) {
    const present = group.filter(path => existsSync(join(root, path)))
    if (present.length === 0) {
      lines.push(`sync: no file of the group is present: ${group.join(' ')}`)
      ok = false
      continue
    }
    const read = (path: string) => readFileSync(join(root, path), 'utf8')
    const edited = present.filter(path => read(path) !== atHead(root, path))
    const editedContents = new Set(edited.map(read))
    if (editedContents.size > 1) {
      lines.push(`sync: left unchanged, edited differently: ${edited.join(', ')}. Make them one edit (keep it in one file, restore the others with git checkout), then run sync again.`)
      ok = false
      continue
    }
    const source = edited[0] ?? (present.includes(group[0]!) ? group[0]! : present[0]!)
    const content = read(source)
    const written = group.filter(path => !existsSync(join(root, path)) || read(path) !== content)
    for (const path of written) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    if (written.length > 0) lines.push(`sync: ${source} -> ${written.join(', ')}`)
  }
  return { ok, lines }
}

if (import.meta.main) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const args = process.argv.slice(2)
  if (args.some(arg => arg !== '--sync')) throw new Error('Usage: bun run scripts/copies.ts [--sync]')
  const outcome = args.includes('--sync') ? syncCopies(root) : checkCopies(root)
  for (const line of outcome.lines) (outcome.ok ? console.log : console.error)(line)
  if (args.includes('--sync') && outcome.ok && outcome.lines.length === 0) console.log('sync: every group is already identical')
  process.exitCode = outcome.ok ? 0 : 1
}
