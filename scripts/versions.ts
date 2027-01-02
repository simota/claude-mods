// An installed mod is updated only when its version rises, so a change to what it ships has to raise it: an edit to a
// shared copy (scripts/copies.ts) changes several mods at once. `bun run scripts/versions.ts` compares every mod with the
// commit users last had; `--bump` raises the patch version of those that need it.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Unraised = { mod: string; version: string; files: string[] }

// Neither runs in a session: no installed mod behaves differently for them.
const UNSHIPPED = /^mods\/[^/]+\/(?:tests|types)\//

function git(root: string, ...args: string[]): string | undefined {
  const ran = Bun.spawnSync(['git', ...args], { cwd: root, stderr: 'ignore' })
  return ran.exitCode === 0 ? ran.stdout.toString() : undefined
}

/** The commit users last had: the one named (a push names what it replaced), else where this branch left origin/main. */
export const baseOf = (root: string, named?: string) => git(root, 'merge-base', named || 'origin/main', 'HEAD')?.trim()

const manifestOf = (mod: string) => `mods/${mod}/.claude-plugin/plugin.json`

const versionIn = (manifest: string) => (JSON.parse(manifest) as { version: string }).version

/** Mods whose shipped files, committed or not, differ from the base while their version has not risen past it. */
export function unraised(root: string, base: string): Unraised[] {
  const changed = git(root, 'diff', '--name-only', '--no-renames', '-z', base, '--', 'mods')
  const untracked = git(root, 'ls-files', '-z', '--others', '--exclude-standard', '--', 'mods')
  if (changed === undefined || untracked === undefined) throw new Error(`git could not compare the mods with ${base}`)
  const files = `${changed}${untracked}`.split('\0').filter(path => path !== '' && !UNSHIPPED.test(path))
  return readdirSync(join(root, 'mods')).sort().flatMap(mod => {
    const own = files.filter(path => path.startsWith(`mods/${mod}/`))
    const before = git(root, 'show', `${base}:${manifestOf(mod)}`)
    if (own.length === 0 || before === undefined || !existsSync(join(root, manifestOf(mod)))) return []
    const version = versionIn(before)
    return Bun.semver.order(versionIn(readFileSync(join(root, manifestOf(mod)), 'utf8')), version) > 0 ? [] : [{ mod, version, files: own }]
  })
}

/** Raises the patch version past the base's, leaving the rest of the manifest as it is written. */
export function bump(root: string, { mod, version }: Unraised): string {
  const path = join(root, manifestOf(mod))
  const manifest = readFileSync(path, 'utf8')
  const [major, minor, patch] = version.split('.').map(Number)
  const next = `${major}.${minor}.${patch! + 1}`
  writeFileSync(path, manifest.replace(/("version"\s*:\s*")[^"]*(")/, `$1${next}$2`))
  return next
}

if (import.meta.main) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const args = process.argv.slice(2)
  if (args.some(arg => arg !== '--bump')) throw new Error('Usage: bun run scripts/versions.ts [--bump]')
  const base = baseOf(root, process.env.VERSIONS_BASE)
  if (base === undefined) {
    console.error('versions: no commit to compare with. Fetch the whole history of origin/main (git fetch --unshallow origin main, or git fetch origin main).')
    process.exit(1)
  }
  const found = unraised(root, base)
  if (args.includes('--bump')) {
    for (const one of found) console.log(`bump: ${one.mod} ${one.version} -> ${bump(root, one)}`)
    if (found.length === 0) console.log(`bump: every mod changed since ${base.slice(0, 7)} already has a raised version`)
  } else {
    for (const { mod, version, files } of found) console.error(`versions: ${mod} ships changes since ${base.slice(0, 7)} but is still ${version}: ${files.join(', ')}`)
    if (found.length > 0) console.error('Run `bun run bump` to raise the patch versions, or set a minor or major one in plugin.json.')
    process.exitCode = found.length === 0 ? 0 : 1
  }
}
