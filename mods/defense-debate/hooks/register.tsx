import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Debater, Diff, Hole, Lane, Result, Round, Run, Scope } from '../types'
import { CLAUDE_HUNT_EFFORT, DEBATERS, clockText, cutToBytes, debateArgv, debatersOf, failureText, hash, lineSplitter, names, readEvent, startFailureText } from './cli'
import {
  MAX_COMMITS,
  MAX_DIFF,
  SCHEMAS,
  STANDING_TEXT,
  challengeHoles,
  challengePrompt,
  closePrompt,
  countsText,
  defendHoles,
  defendPrompt,
  diffInput,
  huntPrompt,
  isContested,
  lateHoles,
  location,
  mergeClaims,
  ordered,
  parseChallenge,
  parseDefend,
  parseHunt,
  raisersOf,
  scopeLabel,
  stanceText,
  standingOf,
} from './debate'
import type { Handed, Raised, SchemaName } from './debate'
import { readChanges } from './fingerprint'
import type { Changes } from './fingerprint'

const PANE = 'defense-debate'
const PANE_TITLE = '防衛議論'

const diff = atom({ plugin: 'defense-debate', key: 'diff' } as const, null as Diff | null)
const run = atom({ plugin: 'defense-debate', key: 'run' } as const, null as Run | null)
const result = atom({ plugin: 'defense-debate', key: 'result' } as const, null as Result | null)
const error = atom({ plugin: 'defense-debate', key: 'error' } as const, null as string | null)
const measurementError = atom({ plugin: 'defense-debate', key: 'measurementError' } as const, null as string | null)
const dismissed = atom({ plugin: 'defense-debate', key: 'dismissed' } as const, [] as string[])
const hiddenFor = atom({ plugin: 'defense-debate', key: 'hiddenFor' } as const, null as string | null)

const SEVERITY_COLOR = { high: 'red', medium: 'yellow', low: 'gray' } as const
const STANDING_COLOR = { confirmed: 'red', disputed: 'yellow', unchallenged: 'cyan', withdrawn: 'gray' } as const
const ROUND_TEXT: Record<Round, string> = { hunt: '洗い出し', challenge: '反論', defend: '弁明' }

type Api = EngineInterface

// Set by register from the options; module-local, as a reload runs register again.
let timeoutMin = 30
let debaters: Debater[] = [...DEBATERS]
// The running children's stops: module-local, as the children die with the module anyway.
let stops: (() => void)[] = []
let isCancelled = false

async function git($: Api, args: string[], stdin?: string) {
  const ran = await $.process.run(['git', ...args], stdin === undefined ? undefined : { stdin })
  return ran.exitCode === 0 && !ran.isStdoutTruncated ? ran.stdout : undefined
}

async function checkedGit($: Api, args: string[], stdin?: string) {
  const text = await git($, args, stdin)
  if (text === undefined) throw new Error('Git の差分を確認できません')
  return text
}

/** A missing initial repository or unborn branch has no target; a lost HEAD is an error. */
async function headOf($: Api): Promise<string | undefined> {
  const ran = await $.process.run(['git', 'rev-parse', 'HEAD'])
  const head = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && head !== '') return head

  const hadTarget = (await read($, diff)) !== null || (await read($, result)) !== null || (await read($, measurementError)) !== null
  if (!hadTarget && ran.exitCode !== 0 && !ran.isStdoutTruncated && !ran.isStderrTruncated) {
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
async function defaultBase($: Api) {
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
async function commitOf($: Api, revision: string) {
  const ran = await $.process.run(['git', 'rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

/** Of the branches given, those holding the fork, each with how many commits it has past the fork. */
async function aheadOfFork($: Api, fork: string, candidates: ReadonlySet<string>) {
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
 * The base a branch is debated against: the branch it was cut from. Walking HEAD's first parents, the first
 * commit another branch holds is where this one left it; of the branches holding that commit, the nearest is
 * the base, the default branch first among equals, then a conventional name, then a remote one.
 * Other branches are all but this one, its copies on remotes, and those holding HEAD (a branch cut from this one);
 * the default branch counts even when it holds HEAD, and its remote copy when this is the default branch, so
 * main debates what it has not pushed. With no other branch sharing HEAD's history, the default branch.
 */
async function baseRef($: Api) {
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
async function mergeBaseOf($: Api, base: string) {
  const ran = await $.process.run(['git', 'merge-base', base, 'HEAD'])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  // Exit 1 with nothing said is Git's answer for no common ancestor; anything else is a failure.
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

/**
 * What a press would debate now, and its key: the working tree against where the branch left its
 * base, so the commits and the uncommitted changes go in together; with no base or no common ancestor, the uncommitted alone.
 */
type MeasuredDiff = Diff & { changes: Changes }

async function measure($: Api): Promise<MeasuredDiff | null> {
  const head = await headOf($)
  if (head === undefined) {
    return null
  }

  const base = await baseRef($)
  const mergeBase = base === undefined ? undefined : await mergeBaseOf($, base)
  const from = mergeBase ?? 'HEAD'
  const changes = await readChanges($, from)
  if (changes.files === 0) return null
  return {
    key: hash(`${base === undefined || mergeBase === undefined ? '' : `${base}\n${mergeBase}\n`}${head}\n${changes.fingerprint}`),
    scope: base === undefined || mergeBase === undefined ? { kind: 'uncommitted' } : { kind: 'base', base, mergeBase },
    files: changes.files,
    insertions: changes.insertions,
    deletions: changes.deletions,
    changes,
  }
}

async function refresh($: Api) {
  try {
    const now = await measure($)
    // The public state stays small; only the in-flight run owns the captured patch.
    await update($, diff, () => (now === null ? null : { key: now.key, scope: now.scope, files: now.files, insertions: now.insertions, deletions: now.deletions }))
    await update($, measurementError, () => null)
    return now
  } catch (err) {
    await update($, diff, () => null)
    await update($, measurementError, () => `差分を確認できません: ${String(err).slice(0, 200)}`)
    return null
  }
}

const visibleHoles = (all: readonly Hole[], hidden: readonly string[]) => all.filter(h => !hidden.includes(h.id))

/** The holes the debate left standing: Claude is asked to close these, never the withdrawn ones. */
const standingHoles = (all: readonly Hole[]) => all.filter(h => h.standing !== 'withdrawn')

/** What a result did not cover: debaters that failed in a round, and those that saw only part of the diff. */
const partialNote = (done: Result) => {
  const failed = [...new Set(done.failures.map(f => f.debater))]
  return `${failed.length === 0 ? '' : ` · ${names(failed)} 失敗あり`}${done.cut.length === 0 ? '' : ` · ${names(done.cut)} は差分の一部のみ`}`
}

const laneText = (lane: Lane) => (lane.state === 'done' ? `${lane.debater} ✓` : lane.state === 'failed' ? `${lane.debater} ✗` : `${lane.debater}: ${lane.phase}`)

async function setStatus($: Api) {
  const r = await read($, run)
  if (r !== null) {
    const finished = r.lanes.filter(lane => lane.state !== 'running').length
    $.ui.status(`🛡 debate ${clockText(r.elapsedS)} ${ROUND_TEXT[r.round]} (${finished}/${r.lanes.length})`)
    return
  }
  if ((await read($, measurementError)) !== null || (await read($, error)) !== null) {
    $.ui.status('🛡 debate 失敗')
    return
  }
  const done = await read($, result)
  const isStale = done !== null && (await read($, diff))?.key !== done.key
  const left = done === null ? [] : visibleHoles(done.holes, await read($, dismissed))
  $.ui.status(done === null ? undefined : `🛡 debate ${countsText(left) || '穴なし'}${partialNote(done)}${isStale ? ' · 古い' : ''}`)
}

async function tickRun($: Api) {
  const now = await $.clock.now()
  await update($, run, r => (r === null ? r : { ...r, elapsedS: Math.round((now - r.startedAt) / 1000) }))
  await setStatus($)
}

const setLane = ($: Api, debater: Debater, lane: Partial<Lane>) =>
  update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(one => (one.debater === debater ? { ...one, ...lane } : one)) }))

/**
 * One debater's child, from spawn to its schema-held answer or why there is none. claude reads the diff on standard
 * input; codex and agy after the prompt.
 */
async function ask($: Api, debater: Debater, prompt: string, schema: SchemaName, handed: Handed, isTimedOut: () => boolean): Promise<{ message?: string; error?: string; isCut: boolean }> {
  const split = lineSplitter()
  let message: string | undefined
  let failure: string | undefined
  let pendingError: string | undefined
  let isComplete = false
  let stderr = ''
  let code: number | undefined
  const input = diffInput(handed, MAX_DIFF[debater])
  const observe = async (line: string) => {
    const seen = readEvent(debater, line)
    if (seen.isNewTurn) {
      message = undefined
      isComplete = false
    }
    if (seen.message !== undefined) {
      message = seen.message
      isComplete = false
    }
    if (seen.error !== undefined) {
      pendingError = seen.error
      isComplete = false
    }
    if (seen.failure !== undefined) {
      failure = seen.failure
      isComplete = false
    }
    if (seen.isComplete) {
      isComplete = true
      pendingError = undefined
    }
    if (seen.phase !== undefined) await setLane($, debater, { phase: seen.phase })
  }
  try {
    if (isCancelled || isTimedOut()) throw new Error('stopped before start')
    const argv = debateArgv(debater, debater === 'claude' ? prompt : `${prompt}\n\n${input.text}`, { path: `${$.plugin.root}/hooks/${schema}.schema.json`, value: SCHEMAS[schema] }, handed.root, schema === 'hunt' ? CLAUDE_HUNT_EFFORT : undefined)
    const stream = $.process.spawn(
      debater === 'claude'
        ? { argv, input: input.text, cwd: handed.root }
        : // agy runs in the mod's own workspace, where its read-only agent is defined.
          { argv, cwd: debater === 'agy' ? `${$.plugin.root}/agy` : handed.root },
    )
    stops.push(() => void stream.return(undefined as never))
    for await (const chunk of stream) {
      if (chunk.stream === 'stderr') {
        stderr = (stderr + chunk.text).slice(-4000)
        continue
      }
      for (const line of split(chunk.text)) await observe(line)
    }
    for (const line of split.flush()) await observe(line)
    code = (await stream.result).code ?? undefined
  } catch (err) {
    return { error: isTimedOut() ? `${timeoutMin}分で打ち切りました` : startFailureText(debater, err), isCut: input.isCut }
  }
  if (isTimedOut()) return { error: `${timeoutMin}分で打ち切りました`, isCut: input.isCut }
  if (code !== 0 || message === undefined || failure !== undefined || !isComplete) {
    const why = failure ?? pendingError ?? (code === 0 && !isComplete ? '回答の完了を確認できません' : undefined)
    return { error: failureText(debater, stderr, why, code ?? null), isCut: input.isCut }
  }
  return { message, isCut: input.isCut }
}

type Failures = Result['failures']

/** One round: every participant at once, each answer held to its schema; a failure fails that participant alone. */
async function roundOf<T>(
  $: Api,
  round: Round,
  asks: readonly { debater: Debater; prompt: string; schema: SchemaName; parse: (text: string) => T }[],
  handed: Handed,
  isTimedOut: () => boolean,
  failures: Failures,
  cut: Set<Debater>,
): Promise<{ debater: Debater; value: T }[]> {
  if (asks.length === 0 || isCancelled) return []
  await update($, run, r => (r === null ? r : { ...r, round, lanes: asks.map(({ debater }): Lane => ({ debater, state: 'running', phase: '起動中' })) }))
  await setStatus($)
  const answers = await Promise.all(
    asks.map(async ({ debater, prompt, schema, parse }) => {
      const asked = await ask($, debater, prompt, schema, handed, isTimedOut)
      let value: T | undefined
      let why = asked.error
      if (asked.message !== undefined) {
        try {
          value = parse(asked.message)
        } catch (err) {
          why = (err as Error).message
        }
      }
      await setLane($, debater, { state: value === undefined ? 'failed' : 'done' })
      if (value === undefined) {
        if (!isCancelled) failures.push({ debater, round, error: why ?? 'error' })
        return []
      }
      if (asked.isCut) cut.add(debater)
      return [{ debater, value }]
    }),
  )
  return answers.flat()
}

/** The messages of the commits under review, newest first, and how many; none when only the uncommitted changes are. */
async function commitsOf($: Api, scope: Scope) {
  if (scope.kind === 'uncommitted') return { text: '', count: 0 }
  const messages = (await checkedGit($, ['log', '--format=%x1e%B', `${scope.mergeBase}..HEAD`]))
    .split('\x1e')
    .map(message => message.trim())
    .filter(message => message !== '')
  return { text: cutToBytes(messages.join('\n---\n'), MAX_COMMITS), count: messages.length }
}

/**
 * The three rounds. hunt: each debater alone. challenge: each that hunted judges every hole it did not raise and adds
 * what all missed. defend: each raiser of a hole someone disagreed with maintains or withdraws it.
 */
async function rounds($: Api, target: MeasuredDiff, isTimedOut: () => boolean): Promise<Omit<Result, 'finishedAt'> | { error: string }> {
  const handed = target.changes
  const scope = target.scope
  const failures: Failures = []
  const cut = new Set<Debater>()
  const commits = await commitsOf($, scope)

  const hunted = await roundOf(
    $,
    'hunt',
    debaters.map(debater => ({ debater, prompt: huntPrompt(scope, debater, handed.root, commits.text), schema: 'hunt' as const, parse: parseHunt })),
    handed,
    isTimedOut,
    failures,
    cut,
  )
  if (hunted.length === 0) return { error: failures.map(f => `${f.debater}: ${f.error}`).join(' / ') || 'どの参加者も答えませんでした' }
  const holes = mergeClaims(hunted.map(({ debater, value }) => ({ debater, holes: value.holes })))

  const judging = hunted
    .map(({ debater }) => ({ debater, others: challengeHoles(holes.filter(h => !raisersOf(h).includes(debater))) }))
    .filter(({ others }) => others.length > 0)
  const challenged = await roundOf(
    $,
    'challenge',
    judging.map(({ debater, others }) => ({
      debater,
      prompt: challengePrompt(scope, debater, handed.root, others),
      schema: 'challenge' as const,
      parse: (text: string) => parseChallenge(text, others.map(h => h.label)),
    })),
    handed,
    isTimedOut,
    failures,
    cut,
  )
  const missed: { debater: Debater; holes: Raised[] }[] = []
  for (const { debater, value } of challenged) {
    for (const verdict of value.verdicts) {
      const hole = holes.find(h => h.label === verdict.label)!
      hole.verdicts.push({ judge: debater, stance: verdict.stance, severity: verdict.severity, reason: verdict.reason })
    }
    missed.push({ debater, holes: value.missed })
  }
  const late = lateHoles(holes, missed)

  const defending = hunted
    .map(({ debater }) => ({ debater, own: defendHoles(holes.filter(h => isContested(h) && raisersOf(h).includes(debater))) }))
    .filter(({ own }) => own.length > 0)
  const defended = await roundOf(
    $,
    'defend',
    defending.map(({ debater, own }) => ({
      debater,
      prompt: defendPrompt(scope, debater, handed.root, own),
      schema: 'defend' as const,
      parse: (text: string) => parseDefend(text, own.map(h => h.label)),
    })),
    handed,
    isTimedOut,
    failures,
    cut,
  )
  for (const { debater, value } of defended) {
    for (const answer of value) holes.find(h => h.label === answer.label)!.answers.push({ debater, stance: answer.stance, reason: answer.reason })
  }

  const all = ordered([...holes, ...late].map(h => ({ ...h, standing: standingOf(h) })))
  return {
    key: target.key,
    scope,
    holes: all,
    summaries: hunted.map(({ debater, value }) => ({ debater, summary: value.summary, count: value.holes.length })),
    cut: DEBATERS.filter(d => cut.has(d)),
    failures,
    commits: commits.count,
  }
}

async function debate($: Api) {
  const target = await refresh($)
  if (target === null) {
    if ((await read($, measurementError)) === null) await update($, error, () => '議論する差分がありません')
    await setStatus($)
    return
  }

  // Decided inside the write, so two presses before the redraw start one debate.
  const startedAt = await $.clock.now()
  let isFirst = false
  await update($, run, current => {
    isFirst = current === null
    return current ?? { key: target.key, round: 'hunt' as const, startedAt, elapsedS: 0, lanes: debaters.map((debater): Lane => ({ debater, state: 'running', phase: '起動中' })) }
  })
  if (!isFirst) return
  // A new debate replaces the last one: its holes go now, not when (or if) the new ones arrive.
  await update($, result, () => null)
  await update($, dismissed, () => [])
  await update($, hiddenFor, () => null)
  isCancelled = false
  stops = []
  let isTimedOut = false

  const tick = $.clock.every(1000, () => void tickRun($))
  const limit = $.clock.after(timeoutMin * 60_000, () => {
    isTimedOut = true
    for (const stop of stops) stop()
  })
  let outcome: Awaited<ReturnType<typeof rounds>>
  try {
    outcome = await rounds($, target, () => isTimedOut)
  } finally {
    tick.cancel()
    limit.cancel()
    stops = []
  }

  if (!isCancelled) {
    if ('error' in outcome) {
      await update($, error, () => outcome.error)
    } else {
      const finishedAt = await $.clock.now()
      await update($, result, () => ({ ...outcome, finishedAt }))
      await update($, error, () => null)
      const left = standingHoles(outcome.holes)
      const failed = outcome.failures.length === 0 ? '' : `（${names([...new Set(outcome.failures.map(f => f.debater))])} は失敗あり）`
      $.ui.toast(left.length === 0 ? `🛡 防衛議論: 穴なし${failed}` : `🛡 防衛議論: ${countsText(outcome.holes)}${failed}`)
    }
  }
  await update($, run, () => null)
  // A debate is asynchronous: edits while it ran must not keep the old result current.
  await refresh($)
  await setStatus($)
}

async function failRun($: Api, err: unknown) {
  await update($, run, () => null)
  await update($, error, () => String(err).slice(0, 200))
  await setStatus($)
}

function startDebate($: Api) {
  // Outlives the press that started it: the children's lives, ended by 中止, the timeout or the module.
  void debate($).catch(err => failRun($, err))
}

function cancel() {
  isCancelled = true
  for (const stop of stops) stop()
}

async function fill($: Api, holes: readonly Hole[], scope: Scope) {
  await $.prompt.fill({ text: closePrompt(holes, scope), mode: 'insert' })
}

async function openPane($: Api) {
  await $.ui.open({ id: PANE, title: PANE_TITLE })
}

const holeLine = (hole: Hole) => `[${STANDING_TEXT[hole.standing]}] ${hole.severity} · ${location(hole)} ${hole.title}（${names(raisersOf(hole))}）`

export const register: Register = (on, options) => {
  timeoutMin = typeof options.timeoutMin === 'number' && options.timeoutMin > 0 ? options.timeoutMin : 30
  debaters = debatersOf(options.debaters)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // A reload killed any child this module had: what it was doing is over.
    await update($, run, () => null)
    await $.command.register({ name: 'debate-diff', description: `${names(debaters)} に現在の差分の防衛的プログラミングの穴を議論させる（読み取り専用）` })
    await $.command.register({ name: 'defense-debate', description: '防衛議論の結果をペインで開く' })
    await refresh($)
    await setStatus($)
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await refresh($)
      await setStatus($)
    }
    return done
  })

  on('command.run', { command: 'debate-diff' }, async $ => {
    if ((await read($, run)) !== null) return { text: '防衛議論はもう走っています。' }
    startDebate($)
    return { text: `${names(debaters)} の防衛議論を始めました。結果は入力欄の上の帯と /defense-debate に出ます。` }
  })

  on('command.run', { command: 'defense-debate' }, async $ => {
    await openPane($)
    return { text: '防衛議論のペインを開きました。' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const now = await read($, diff)
    const running = await read($, run)
    const done = await read($, result)
    const unmeasured = await read($, measurementError)
    const failed = unmeasured ?? (await read($, error))
    const hidden = await read($, dismissed)
    const closedFor = await read($, hiddenFor)
    const { Box, Button, Text } = $.ui.resolve(e)

    // Stack this row above what the plugins beneath and the engine draw, rather than in its place.
    const below = await next(e)
    const stack = (row: RenderChildren) => (
      <Box flexDirection="column">
        {row}
        {below}
      </Box>
    )

    if (running !== null) {
      return stack(
        <Box>
          <Text color="cyan" wrap="truncate-end">
            🛡 {clockText(running.elapsedS)} · {ROUND_TEXT[running.round]} · {running.lanes.map(laneText).join(' · ')}{' '}
          </Text>
          <Button key="cancel" label="中止" onPress={cancel} />
        </Box>,
      )
    }
    if (failed !== null) {
      // Dismissal hides the band, not the failure that invalidated the last result.
      if (unmeasured === null && closedFor === `error:${failed}`) return below
      return stack(
        <Box>
          <Text color="red" wrap="truncate-end">
            🛡 防衛議論失敗: {failed}{' '}
          </Text>
          {now !== null && <Button key="retry" label="再試行" variant="primary" onPress={() => startDebate($)} />}
          {unmeasured !== null ? (
            <Button
              key="remeasure"
              label="再確認"
              onPress={async () => {
                await refresh($)
                await setStatus($)
              }}
            />
          ) : (
            <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, hiddenFor, () => `error:${failed}`)} />
          )}
        </Box>,
      )
    }
    if (now === null || closedFor === now.key) return below

    const close = <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, hiddenFor, () => now.key)} />
    if (done !== null && done.key === now.key) {
      const visible = visibleHoles(done.holes, hidden)
      const left = standingHoles(visible)
      const top = left[0]
      const partial = partialNote(done)
      if (top === undefined) {
        return stack(
          <Box>
            {/* A partial result is not a clean one: a debater that failed found nothing only by not looking. */}
            <Text color={partial === '' ? 'green' : 'yellow'} wrap="truncate-end">
              🛡 穴なし（{names(done.summaries.map(s => s.debater))}）{countsText(visible) === '' ? '' : ` · ${countsText(visible)}`}
              {partial}{' '}
            </Text>
            <Button key="again" label="再議論" onPress={() => startDebate($)} />
            {close}
          </Box>,
        )
      }
      return stack(
        <Box>
          <Text color={SEVERITY_COLOR[top.severity]} wrap="truncate-end">
            🛡 {holeLine(top)} · {countsText(visible)}
            {partial}{' '}
          </Text>
          <Button key="fix" label="Claude に塞がせる" variant="primary" onPress={() => fill($, left, done.scope)} />
          <Button key="detail" label="詳細" onPress={() => openPane($)} />
          <Button key="again" label="再議論" onPress={() => startDebate($)} />
          {close}
        </Box>,
      )
    }

    const stale = done === null ? '' : ` · 前回の${done.holes.length}件は古い`
    return stack(
      <Box>
        <Text dimColor wrap="truncate-end">
          🛡 未議論（{scopeLabel(now.scope)}） {now.files}ファイル +{now.insertions} −{now.deletions}
          {stale}{' '}
        </Text>
        <Button key="debate" label={`${names(debaters)} で防衛議論`} variant="primary" onPress={() => startDebate($)} />
        {close}
      </Box>,
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, diff)
    const running = await read($, run)
    const done = await read($, result)
    const failed = (await read($, measurementError)) ?? (await read($, error))
    const hidden = await read($, dismissed)
    const visible = done === null ? [] : visibleHoles(done.holes, hidden)
    const isStale = done !== null && now?.key !== done.key
    const head =
      running !== null
        ? `実行中 ${clockText(running.elapsedS)} · ${ROUND_TEXT[running.round]} · ${running.lanes.map(laneText).join(' · ')}`
        : failed !== null
          ? `失敗: ${failed}`
          : done === null
            ? 'まだ議論していません'
            : `${scopeLabel(done.scope)} · ${countsText(visible) || '穴なし'}${done.commits === 0 ? '' : ` · コミット${done.commits}件`}${isStale ? ' · 古い' : ''}`

    return (
      <Box flexDirection="column">
        <Box>
          <Text bold wrap="truncate-end">
            {head}{' '}
          </Text>
          {running !== null ? (
            <Button key="cancel" label="中止" onPress={cancel} />
          ) : (
            now !== null && <Button key="debate" label={`${names(debaters)} で防衛議論`} variant="primary" onPress={() => startDebate($)} />
          )}
        </Box>
        {done !== null &&
          done.summaries.map(s => (
            <Text key={`s-${s.debater}`} dimColor wrap="truncate-end">
              {s.debater}（{s.count}件{done.cut.includes(s.debater) ? '・差分の一部のみ' : ''}）{s.summary === '' ? '' : `: ${s.summary}`}
            </Text>
          ))}
        {done !== null &&
          done.failures.map(f => (
            <Text key={`x-${f.debater}-${f.round}`} color="red" wrap="truncate-end">
              {f.debater} 失敗（{ROUND_TEXT[f.round]}）: {f.error}
            </Text>
          ))}
        {done !== null &&
          // Every hole: the engine scrolls the pane's body over a tree taller than it.
          visible.map(hole => (
            <Box flexDirection="column" key={`h-${hole.id}`}>
              <Box>
                <Text color={STANDING_COLOR[hole.standing]} dimColor={isStale} wrap="truncate-end">
                  {hole.label} {holeLine(hole)}
                  {hole.isLate ? ' · 反論で追加' : ''}{' '}
                </Text>
                {hole.standing !== 'withdrawn' && <Button key={`fix-${hole.id}`} label="塞がせる" onPress={() => fill($, [hole], done.scope)} />}
                <Button key={`drop-${hole.id}`} label="却下" onPress={() => update($, dismissed, all => [...all, hole.id])} />
              </Box>
              {hole.claims.map(c => (
                <Text key={`c-${hole.id}-${c.debater}`} dimColor wrap="truncate-end">
                  {'  '}
                  {c.debater}: {c.body} → ガード: {c.guard}
                </Text>
              ))}
              {hole.verdicts.map(v => (
                <Text key={`v-${hole.id}-${v.judge}`} dimColor wrap="truncate-end">
                  {'  '}
                  {v.judge} {stanceText(v.stance)}（{v.severity}）: {v.reason}
                </Text>
              ))}
              {hole.answers.map(a => (
                <Text key={`a-${hole.id}-${a.debater}`} dimColor wrap="truncate-end">
                  {'  '}
                  {a.debater} 弁明 {stanceText(a.stance)}: {a.reason}
                </Text>
              ))}
            </Box>
          ))}
      </Box>
    )
  })
}
