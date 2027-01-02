// What a press covers: the working tree against where the branch left its base. Every mod that hands the branch's diff
// to agents holds this same file (scripts/copies.ts).
import { bytes, cutToBytes, hash } from './agents'
import { readChanges } from './fingerprint'
import type { Changes, GitReader } from './fingerprint'

/** The working tree against the base it forked from, or the uncommitted changes when there is no base. */
export type Scope = { kind: 'uncommitted' } | { kind: 'base'; base: string; mergeBase: string }

/** What a press would cover now. `key` changes with the base, HEAD or any content under it. */
export type Target = { key: string; scope: Scope; changes: Changes }

async function git($: GitReader, args: string[], stdin?: string) {
  const ran = await $.process.run(['git', ...args], stdin === undefined ? undefined : { stdin })
  return ran.exitCode === 0 && !ran.isStdoutTruncated ? ran.stdout : undefined
}

async function checkedGit($: GitReader, args: string[], stdin?: string) {
  const text = await git($, args, stdin)
  if (text === undefined) throw new Error('Git の差分を確認できません')
  return text
}

/** HEAD's commit. Before anything was measured, no repository or an unborn branch is no target; a HEAD lost since is an error. */
async function headOf($: GitReader, isFirst: boolean): Promise<string | undefined> {
  const ran = await $.process.run(['git', 'rev-parse', 'HEAD'])
  const head = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && head !== '') return head

  if (isFirst && ran.exitCode !== 0 && !ran.isStdoutTruncated && !ran.isStderrTruncated) {
    if (/^fatal: not a git repository\b/m.test(ran.stderr)) return undefined
    // Verify an unborn/orphan branch through Git, rather than treating every
    // failed rev-parse (permissions, damaged objects, etc.) as an empty tree.
    if ((await git($, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true') {
      const branch = (await git($, ['symbolic-ref', '--quiet', 'HEAD']))?.trim()
      if (branch?.startsWith('refs/heads/')) {
        const exists = await $.process.run(['git', 'show-ref', '--verify', '--quiet', branch])
        if (exists.exitCode === 1 && !exists.isStdoutTruncated && !exists.isStderrTruncated && exists.stdout === '' && exists.stderr === '') return undefined
      }
    }
  }
  throw new Error('Git の HEAD を取得できず、差分を確認できません')
}

const BASES = ['origin/main', 'origin/master', 'main', 'master']

/** Origin's default branch, else the first of BASES that exists. */
async function defaultBase($: GitReader) {
  const remote = (await git($, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']))?.trim()
  if (remote !== undefined && remote !== '') {
    return remote
  }
  for (const ref of BASES) {
    if ((await git($, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) !== undefined) return ref
  }
  return undefined
}

// Branch names that are bases by convention: among branches as near to the fork, they name it first.
const LONG_LIVED = ['main', 'master', 'develop', 'development', 'dev', 'trunk']

const refLines = (text: string) => text.split('\n').filter(line => line !== '')
const shortName = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')
// A remote-tracking branch's name on its remote: origin/feat/x is feat/x.
const branchName = (ref: string) => (ref.startsWith('refs/remotes/') ? shortName(ref).replace(/^[^/]+\//, '') : shortName(ref))

/** A revision's commit; undefined when it does not exist (past the root, beyond a shallow clone's edge). */
async function commitOf($: GitReader, revision: string) {
  const ran = await $.process.run(['git', 'rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

/** Of the branches given, those holding the fork, each with how many commits it has past the fork. */
async function aheadOfFork($: GitReader, fork: string, candidates: ReadonlySet<string>) {
  const ran = await $.process.run(['git', 'for-each-ref', '--contains', fork, `--format=%(refname)%09%(ahead-behind:${fork})`, 'refs/heads', 'refs/remotes'])
  if (ran.exitCode === 0 && !ran.isStdoutTruncated) {
    return refLines(ran.stdout)
      .map(line => line.split('\t'))
      .filter(([ref]) => candidates.has(ref!))
      .map(([ref, counts]) => ({ ref: ref!, ahead: Number(counts!.split(' ')[0]) }))
  }
  // Git before 2.41 has no ahead-behind: count each branch holding the fork on its own.
  if (ran.exitCode !== 128 || !/unknown field name/.test(ran.stderr)) throw new Error('Git の差分を確認できません')
  const holding = refLines(await checkedGit($, ['for-each-ref', '--contains', fork, '--format=%(refname)', 'refs/heads', 'refs/remotes'])).filter(ref => candidates.has(ref))
  return Promise.all(holding.map(async ref => ({ ref, ahead: Number((await checkedGit($, ['rev-list', '--count', `${fork}..${ref}`])).trim()) })))
}

/**
 * The base a branch is reviewed against: the branch it was cut from. Walking HEAD's first parents, the first
 * commit another branch holds is where this one left it; of the branches holding that commit, the nearest is
 * the base, the default branch first among equals, then a conventional name, then a remote one.
 * Other branches are all but this one, its copies on remotes, and those holding HEAD (a branch cut from this one);
 * the default branch counts even when it holds HEAD, and its remote copy when this is the default branch, so
 * main reviews what it has not pushed. With no other branch sharing HEAD's history, the default branch.
 */
async function baseRef($: GitReader) {
  const fallback = await defaultBase($)
  const defaults = fallback === undefined ? [] : [fallback, fallback.replace(/^origin\//, '')]
  const current = (await git($, ['symbolic-ref', '--quiet', 'HEAD']))?.trim().replace(/^refs\/heads\//, '')
  const all = refLines(await checkedGit($, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']))
  const withoutHead = new Set(refLines(await checkedGit($, ['for-each-ref', '--no-contains', 'HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes'])))
  const others = new Set(
    all.filter(ref => {
      // origin/HEAD only names the default branch, which is listed itself.
      if (/^refs\/remotes\/[^/]+\/HEAD$/.test(ref)) return false
      if (ref === `refs/heads/${current}`) return false
      if (defaults.includes(shortName(ref))) return true
      if (ref.startsWith('refs/remotes/') && branchName(ref) === current) return false
      return withoutHead.has(ref)
    }),
  )
  if (others.size === 0) return fallback

  const own = await checkedGit($, ['rev-list', '--count', '--first-parent', 'HEAD', '--stdin'], [...others].map(ref => `^${ref}\n`).join(''))
  const fork = await commitOf($, `HEAD~${own.trim()}`)
  if (fork === undefined) return fallback

  const rank = (ref: string) =>
    defaults.includes(shortName(ref)) ? defaults.indexOf(shortName(ref)) : (LONG_LIVED.includes(branchName(ref)) ? 2 : 4) + (ref.startsWith('refs/remotes/') ? 0 : 1)
  const nearest = (await aheadOfFork($, fork, others)).sort((a, b) => a.ahead - b.ahead || rank(a.ref) - rank(b.ref))[0]
  return nearest === undefined ? fallback : shortName(nearest.ref)
}

/** Where HEAD left the base; undefined when they share no history (an orphan branch, a shallow clone). */
async function mergeBaseOf($: GitReader, base: string) {
  const ran = await $.process.run(['git', 'merge-base', base, 'HEAD'])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  // Exit 1 with nothing said is Git's answer for no common ancestor; anything else is a failure.
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

/**
 * What a press would cover now: the working tree against where the branch left its base, so the commits and the
 * uncommitted changes go in together; with no base or no common ancestor, the uncommitted alone. null when nothing
 * changed. `isFirst`: nothing was measured before, so a missing repository is no target rather than a failure.
 */
export async function targetOf($: GitReader, isFirst: boolean): Promise<Target | null> {
  const head = await headOf($, isFirst)
  if (head === undefined) return null
  const base = await baseRef($)
  const mergeBase = base === undefined ? undefined : await mergeBaseOf($, base)
  const changes = await readChanges($, mergeBase ?? 'HEAD')
  if (changes.files === 0) return null
  return base === undefined || mergeBase === undefined
    ? { key: hash(`${head}\n${changes.fingerprint}`), scope: { kind: 'uncommitted' }, changes }
    : { key: hash(`${base}\n${mergeBase}\n${head}\n${changes.fingerprint}`), scope: { kind: 'base', base, mergeBase }, changes }
}

export const scopeLabel = (scope: Scope) => (scope.kind === 'uncommitted' ? '未コミットの変更' : `${scope.base} との差分`)

/** The scope as an agent is told it. */
export const scopeText = (scope: Scope) =>
  `the diff of this working tree against ${scope.kind === 'uncommitted' ? 'HEAD (the uncommitted changes)' : `where it left ${scope.base}, including its commits and uncommitted edits`}, then the untracked files it adds`

const MAX_COMMITS = 8_000

/** The messages of the commits under the scope, newest first, in at most MAX_COMMITS UTF-8 bytes, and how many; none when only the uncommitted changes are. */
export async function commitsOf($: GitReader, scope: Scope) {
  if (scope.kind === 'uncommitted') return { text: '', count: 0 }
  const messages = (await checkedGit($, ['log', '--format=%x1e%B', `${scope.mergeBase}..HEAD`]))
    .split('\x1e')
    .map(message => message.trim())
    .filter(message => message !== '')
  return { text: cutToBytes(messages.join('\n---\n'), MAX_COMMITS), count: messages.length }
}

const CUT_NOTE = '\n… (cut here: the rest of the diff is not shown, so changes and removed lines past this point are unseen)'

/** The captured diff as an agent reads it, in at most max UTF-8 bytes, and whether it had to be cut. */
export const diffInput = (handed: Pick<Changes, 'changed' | 'patch' | 'untracked'>, max: number): { text: string; isCut: boolean } => {
  // Named ahead of the diff, so a cut diff still says which files to read.
  const head = `Changed files:\n${handed.changed.join('\n')}`
  const tail = handed.untracked.length === 0 ? 'No untracked files.' : `Untracked files:\n${handed.untracked.join('\n')}`
  const room = max - bytes([head, '```diff', '', '```', tail].join('\n')) - bytes(CUT_NOTE)
  const isPatchCut = bytes(handed.patch) > room
  const patch = isPatchCut ? `${cutToBytes(handed.patch, Math.max(0, room))}${CUT_NOTE}` : handed.patch
  const text = [head, '```diff', patch, '```', tail].join('\n')
  // File lists alone past the limit: cut them too, rather than fail to start.
  return bytes(text) > max ? { text: cutToBytes(text, max), isCut: true } : { text, isCut: isPatchCut }
}
