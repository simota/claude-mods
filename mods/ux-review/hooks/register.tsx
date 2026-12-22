import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Diff, Finding, IntentNote, Lane, Result, Reviewer, Run, Scope } from '../types'
import { readChanges } from './fingerprint'
import type { Changes } from './fingerprint'

import {
  AXES,
  AXIS_NAMES,
  REVIEWERS,
  MAX_COMMITS,
  MAX_INPUT,
  briefOf,
  briefPrompt,
  cutToBytes,
  detailLines,
  diffInput,
  clockText,
  failureText,
  fixPrompt,
  hash,
  isUiFile,
  lineSplitter,
  location,
  mergeReviews,
  names,
  parseReview,
  readEvent,
  reviewArgv,
  reviewersIn,
  reviewersOf,
  scopeLabel,
  startFailureText,
  uncheckedIn,
} from './reviewers'
import type { Handed, Intent, Review } from './reviewers'

const PANE = 'ux-review'
const PANE_TITLE = 'UX レビュー'

const diff = atom({ plugin: 'ux-review', key: 'diff' } as const, null as Diff | null)
const run = atom({ plugin: 'ux-review', key: 'run' } as const, null as Run | null)
const result = atom({ plugin: 'ux-review', key: 'result' } as const, null as Result | null)
const error = atom({ plugin: 'ux-review', key: 'error' } as const, null as string | null)
const measurementError = atom({ plugin: 'ux-review', key: 'measurementError' } as const, null as string | null)
const dismissed = atom({ plugin: 'ux-review', key: 'dismissed' } as const, [] as string[])
const hiddenFor = atom({ plugin: 'ux-review', key: 'hiddenFor' } as const, null as string | null)

const SEVERITY_COLOR = { high: 'red', medium: 'yellow', low: 'gray' } as const

type Api = EngineInterface

let timeoutMin = 30
let reviewers: Reviewer[] = [...REVIEWERS]
let isSessionIntent = true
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

async function headOf($: Api): Promise<string | undefined> {
  const ran = await $.process.run(['git', 'rev-parse', 'HEAD'])
  const head = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && head !== '') return head

  const hadTarget = (await read($, diff)) !== null || (await read($, result)) !== null || (await read($, measurementError)) !== null
  if (!hadTarget && ran.exitCode !== 0 && !ran.isStdoutTruncated && !ran.isStderrTruncated) {
    if (/^fatal: not a git repository\b/m.test(ran.stderr)) return undefined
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

const LONG_LIVED = ['main', 'master', 'develop', 'development', 'dev', 'trunk']

const refLines = (text: string) => text.split('\n').filter(line => line !== '')
const shortName = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')
const branchName = (ref: string) => (ref.startsWith('refs/remotes/') ? shortName(ref).replace(/^[^/]+\//, '') : shortName(ref))

async function commitOf($: Api, revision: string) {
  const ran = await $.process.run(['git', 'rev-parse', '--verify', '--quiet', `${revision}^{commit}`])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

async function aheadOfFork($: Api, fork: string, candidates: ReadonlySet<string>) {
  const ran = await $.process.run(['git', 'for-each-ref', '--contains', fork, `--format=%(refname)%09%(ahead-behind:${fork})`, 'refs/heads', 'refs/remotes'])
  if (ran.exitCode === 0 && !ran.isStdoutTruncated) {
    return refLines(ran.stdout)
      .map(line => line.split('\t'))
      .filter(([ref]) => candidates.has(ref!))
      .map(([ref, counts]) => ({ ref: ref!, ahead: Number(counts!.split(' ')[0]) }))
  }
  if (ran.exitCode !== 128 || !/unknown field name/.test(ran.stderr)) throw new Error('Git の差分を確認できません')
  const holding = refLines(await checkedGit($, ['for-each-ref', '--contains', fork, '--format=%(refname)', 'refs/heads', 'refs/remotes'])).filter(ref => candidates.has(ref))
  return Promise.all(holding.map(async ref => ({ ref, ahead: Number((await checkedGit($, ['rev-list', '--count', `${fork}..${ref}`])).trim()) })))
}

async function baseRef($: Api) {
  const fallback = await defaultBase($)
  const defaults = fallback === undefined ? [] : [fallback, fallback.replace(/^origin\//, '')]
  const current = (await git($, ['symbolic-ref', '--quiet', 'HEAD']))?.trim().replace(/^refs\/heads\//, '')
  const all = refLines(await checkedGit($, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']))
  const withoutHead = new Set(refLines(await checkedGit($, ['for-each-ref', '--no-contains', 'HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes'])))
  const others = new Set(
    all.filter(ref => {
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

async function mergeBaseOf($: Api, base: string) {
  const ran = await $.process.run(['git', 'merge-base', base, 'HEAD'])
  const found = ran.stdout.trim()
  if (ran.exitCode === 0 && !ran.isStdoutTruncated && found !== '') return found
  if (ran.exitCode === 1 && ran.stdout === '' && ran.stderr === '') return undefined
  throw new Error('Git の差分を確認できません')
}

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
    isUi: [...changes.changed, ...changes.untracked].some(isUiFile),
    changes,
  }
}

async function refresh($: Api) {
  try {
    const now = await measure($)
    await update($, diff, () => now === null ? null : { key: now.key, scope: now.scope, files: now.files, insertions: now.insertions, deletions: now.deletions, isUi: now.isUi })
    await update($, measurementError, () => null)
    return now
  } catch (err) {
    await update($, diff, () => null)
    await update($, measurementError, () => `差分を確認できません: ${String(err).slice(0, 200)}`)
    return null
  }
}

const visibleFindings = (all: readonly Finding[], hidden: readonly string[]) => all.filter(f => !hidden.includes(f.id))

const partialNote = (done: Result) => {
  const cut = done.reviews.filter(r => r.isCut).map(r => r.reviewer)
  const unchecked = done.reviews.flatMap(r => (uncheckedIn(r.coverage).length === 0 ? [] : [`${r.reviewer} は${uncheckedIn(r.coverage).length}観点が未確認`]))
  return `${done.failures.length === 0 ? '' : ` · ${names(done.failures.map(f => f.reviewer))} 失敗`}${cut.length === 0 ? '' : ` · ${names(cut)} は差分の一部のみ`}${unchecked.map(text => ` · ${text}`).join('')}`
}

const intentText = (note: IntentNote) => {
  const from = [...(note.brief === '' ? [] : ['会話のブリーフ']), ...(note.commits === 0 ? [] : [`コミット${note.commits}件`])]
  return `意図: ${from.length === 0 ? 'なし' : from.join('・')}${note.briefSkipped === null ? '' : ` · 会話: ${note.briefSkipped}`}`
}

const laneText = (lane: Lane) => (lane.state === 'done' ? `${lane.reviewer} ✓` : lane.state === 'failed' ? `${lane.reviewer} ✗` : `${lane.reviewer}: ${lane.phase}`)

async function setStatus($: Api) {
  const r = await read($, run)
  if (r !== null) {
    const finished = r.lanes.filter(lane => lane.state !== 'running').length
    $.ui.status(`🎨 ux ${clockText(r.elapsedS)} (${finished}/${r.lanes.length})`)
    return
  }
  if ((await read($, measurementError)) !== null || (await read($, error)) !== null) {
    $.ui.status('🎨 ux 失敗')
    return
  }
  const done = await read($, result)
  const isStale = done !== null && (await read($, diff))?.key !== done.key
  $.ui.status(done === null ? undefined : `🎨 ux ${visibleFindings(done.findings, await read($, dismissed)).length}件${partialNote(done)}${isStale ? ' · 古い' : ''}`)
}

async function tickRun($: Api) {
  const now = await $.clock.now()
  await update($, run, r => (r === null ? r : { ...r, elapsedS: Math.round((now - r.startedAt) / 1000) }))
  await setStatus($)
}

const setLane = ($: Api, reviewer: Reviewer, lane: Partial<Lane>) =>
  update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(one => (one.reviewer === reviewer ? { ...one, ...lane } : one)) }))

type Outcome = { reviewer: Reviewer; review?: Review; error?: string; isCut?: boolean }

async function commitsOf($: Api, scope: Scope) {
  if (scope.kind === 'uncommitted') return { text: '', count: 0 }
  const messages = (await checkedGit($, ['log', '--format=%x1e%B', `${scope.mergeBase}..HEAD`]))
    .split('\x1e')
    .map(message => message.trim())
    .filter(message => message !== '')
  return { text: cutToBytes(messages.join('\n---\n'), MAX_COMMITS), count: messages.length }
}

async function intentOf($: Api, scope: Scope, handed: Handed): Promise<{ intent: Intent; note: IntentNote }> {
  const commits = await commitsOf($, scope)
  let brief = ''
  let skipped: string | null = null
  if (!isSessionIntent) {
    skipped = '設定でオフ'
  } else {
    try {
      const reply = await $.model.fork({ prompt: briefPrompt([...handed.changed, ...handed.untracked]) })
      if (!reply.isAnswered) skipped = `会話を読めません（${reply.reason}）`
      else {
        brief = briefOf(reply.text)
        if (brief === '') skipped = '会話にこの変更の記述なし'
      }
    } catch (err) {
      skipped = `会話を読めません（${String(err).slice(0, 100)}）`
    }
  }
  return { intent: { brief, commits: commits.text }, note: { brief, briefSkipped: skipped, commits: commits.count } }
}

async function reviewWith($: Api, reviewer: Reviewer, scope: Scope, handed: Handed, intent: Intent, isTimedOut: () => boolean): Promise<Outcome> {
  const split = lineSplitter()
  let message: string | undefined
  let failure: string | undefined
  let pendingError: string | undefined
  let isComplete = false
  let stderr = ''
  let code: number | null | undefined
  let startError: string | undefined
  let isCut = false
  const observe = async (line: string) => {
    const seen = readEvent(reviewer, line)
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
    failure = seen.failure ?? failure
    if (seen.isComplete) {
      isComplete = true
      pendingError = undefined
    }
    if (seen.phase !== undefined) await setLane($, reviewer, { phase: seen.phase })
  }
  try {
    if (isCancelled || isTimedOut()) throw new Error('stopped before start')
    const input = diffInput(handed, MAX_INPUT[reviewer])
    isCut = input.isCut
    const argv = reviewArgv(reviewer, scope, `${$.plugin.root}/hooks/schema.json`, { root: handed.root, text: input.text }, intent)
    const stream = $.process.spawn(
      reviewer === 'claude'
        ? { argv, input: input.text, cwd: handed.root }
        : reviewer === 'agy'
          ? { argv, cwd: `${$.plugin.root}/agy` }
          : { argv, cwd: handed.root },
    )
    stops.push(() => void stream.return(undefined as never))
    for await (const chunk of stream) {
      if (chunk.stream === 'stderr') {
        stderr = (stderr + chunk.text).slice(-4000)
        continue
      }
      for (const line of split(chunk.text)) {
        await observe(line)
      }
    }
    for (const line of split.flush()) await observe(line)
    code = (await stream.result).code
  } catch (err) {
    startError = startFailureText(reviewer, err)
  }

  let outcome: Outcome
  if (isTimedOut()) {
    outcome = { reviewer, error: `${timeoutMin}分で打ち切りました` }
  } else if (startError !== undefined || code !== 0 || failure !== undefined || pendingError !== undefined || !isComplete || message === undefined) {
    const reason = failure ?? pendingError ?? (code === 0 && !isComplete ? 'レビューの完了を確認できません' : undefined)
    outcome = { reviewer, error: startError ?? failureText(reviewer, stderr, reason, code ?? null) }
  } else {
    try {
      outcome = { reviewer, review: parseReview(message), isCut }
    } catch (err) {
      outcome = { reviewer, error: (err as Error).message }
    }
  }
  await setLane($, reviewer, { state: outcome.review === undefined ? 'failed' : 'done' })
  return outcome
}

async function review($: Api) {
  const target = await refresh($)
  if (target === null) {
    if ((await read($, measurementError)) === null) await update($, error, () => 'レビューする差分がありません')
    await setStatus($)
    return
  }

  const startedAt = await $.clock.now()
  const chosen = reviewers
  let isFirst = false
  await update($, run, current => {
    isFirst = current === null
    return current ?? { key: target.key, startedAt, elapsedS: 0, lanes: chosen.map((reviewer): Lane => ({ reviewer, state: 'running', phase: '起動中' })) }
  })
  if (!isFirst) {
    return
  }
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
  let outcomes: Outcome[]
  let intentNote: IntentNote
  try {
    await update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(lane => ({ ...lane, phase: '意図を整理中' })) }))
    const gathered = await intentOf($, target.scope, target.changes)
    intentNote = gathered.note
    await update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(lane => ({ ...lane, phase: '起動中' })) }))
    outcomes = await Promise.all(chosen.map(reviewer => reviewWith($, reviewer, target.scope, target.changes, gathered.intent, () => isTimedOut)))
  } finally {
    tick.cancel()
    limit.cancel()
    stops = []
  }

  if (!isCancelled) {
    const answered = outcomes.flatMap(o => (o.review === undefined ? [] : [{ reviewer: o.reviewer, review: o.review, isCut: o.isCut === true }]))
    const failures = outcomes.flatMap(o => (o.error === undefined ? [] : [{ reviewer: o.reviewer, error: o.error }]))
    if (answered.length === 0) {
      await update($, error, () => failures.map(f => `${f.reviewer}: ${f.error}`).join(' / '))
    } else {
      const findings = mergeReviews(answered)
      const finishedAt = await $.clock.now()
      const reviews = answered.map(({ reviewer, review, isCut }) => ({ reviewer, summary: review.summary, count: review.opinions.length, isCut, coverage: review.coverage }))
      await update($, result, () => ({ key: target.key, scope: target.scope, findings, reviews, failures, intent: intentNote, finishedAt }))
      await update($, error, () => null)
      await update($, dismissed, () => [])
      const failed = failures.length === 0 ? '' : `（${names(failures.map(f => f.reviewer))} は失敗）`
      $.ui.toast(findings.length === 0 ? `🎨 UX レビュー: 指摘なし${failed}` : `🎨 UX レビュー: ${findings.length}件の指摘${failed}`)
    }
  }
  await update($, run, () => null)
  await refresh($)
  await setStatus($)
}

async function failRun($: Api, err: unknown) {
  await update($, run, () => null)
  await update($, error, () => String(err).slice(0, 200))
  await setStatus($)
}

function startReview($: Api) {
  void review($).catch(err => failRun($, err))
}

function cancel() {
  isCancelled = true
  for (const stop of stops) stop()
}

async function fill($: Api, findings: readonly Finding[], scope: Scope) {
  await $.prompt.fill({ text: fixPrompt(findings, scope), mode: 'insert' })
}

async function openPane($: Api) {
  await $.ui.open({ id: PANE, title: PANE_TITLE })
}

export const register: Register = (on, options) => {
  timeoutMin = typeof options.timeoutMin === 'number' && options.timeoutMin > 0 ? options.timeoutMin : 30
  reviewers = reviewersOf(options.reviewers)
  isSessionIntent = options.sessionIntent !== false

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await update($, run, () => null)
    await $.command.register({ name: 'ux-diff', description: `${names(reviewers)} に現在の差分の UX をレビューさせる（読み取り専用）` })
    await $.command.register({ name: 'ux-review', description: 'UX レビューの指摘をペインで開く' })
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

  on('command.run', { command: 'ux-diff' }, async $ => {
    if ((await read($, run)) !== null) {
      return { text: 'UX レビューはもう走っています。' }
    }
    startReview($)
    return { text: `${names(reviewers)} のUX レビューを始めました。結果は入力欄の上の帯と /ux-review に出ます。` }
  })

  on('command.run', { command: 'ux-review' }, async $ => {
    await openPane($)
    return { text: 'UX レビューのペインを開きました。' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const now = await read($, diff)
    const running = await read($, run)
    const done = await read($, result)
    const unmeasured = await read($, measurementError)
    const failed = unmeasured ?? (await read($, error))
    const hidden = await read($, dismissed)
    const closedFor = await read($, hiddenFor)
    const { Box, Button, Text } = $.ui.resolve(e)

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
            🎨 {clockText(running.elapsedS)} · {running.lanes.map(laneText).join(' · ')}{' '}
          </Text>
          <Button key="cancel" label="中止" onPress={cancel} />
        </Box>,
      )
    }
    if (failed !== null) {
      if (unmeasured === null && closedFor === `error:${failed}`) return below
      return stack(
        <Box>
          <Text color="red" wrap="truncate-end">
            🎨 UX レビュー失敗: {failed}{' '}
          </Text>
          {now !== null && <Button key="retry" label="再試行" variant="primary" onPress={() => startReview($)} />}
          {unmeasured !== null ? (
            <Button key="remeasure" label="再確認" onPress={async () => {
              await refresh($)
              await setStatus($)
            }} />
          ) : (
            <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, hiddenFor, () => `error:${failed}`)} />
          )}
        </Box>,
      )
    }
    if (now === null || closedFor === now.key) {
      return below
    }

    const close = <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, hiddenFor, () => now.key)} />
    if (done !== null && done.key === now.key) {
      const left = visibleFindings(done.findings, hidden)
      const top = left[0]
      const partial = partialNote(done)
      if (top === undefined) {
        const said = done.reviews.filter(r => r.summary !== '').map(r => `${r.reviewer}: ${r.summary}`).join(' / ')
        return stack(
          <Box>
            <Text color={partial === '' ? 'green' : 'yellow'} wrap="truncate-end">
              🎨 UX の指摘なし（{names(done.reviews.map(r => r.reviewer))}）{partial}
              {said === '' ? '' : ` · ${said}`}{' '}
            </Text>
            {(done.failures.length > 0 || done.reviews.some(r => uncheckedIn(r.coverage).length > 0)) && <Button key="again" label="再レビュー" onPress={() => startReview($)} />}
            {close}
          </Box>,
        )
      }
      return stack(
        <Box>
          <Text color={SEVERITY_COLOR[top.severity]} wrap="truncate-end">
            🎨 {top.severity} · {AXES[top.axis].label} · {location(top)} {top.title}（{names(reviewersIn(top))}）
            {left.length > 1 ? ` · ほか${left.length - 1}件` : ''}
            {partial}{' '}
          </Text>
          <Button key="fix" label="Claude に直させる" variant="primary" onPress={() => fill($, left, done.scope)} />
          <Button key="detail" label="詳細" onPress={() => openPane($)} />
          <Button key="again" label="再レビュー" onPress={() => startReview($)} />
          {close}
        </Box>,
      )
    }

    if (!now.isUi && done === null) return below

    const stale = done === null ? '' : ` · 前回の${done.findings.length}件は古い`
    return stack(
      <Box>
        <Text dimColor wrap="truncate-end">
          🎨 UX 未レビュー（{scopeLabel(now.scope)}） {now.files}ファイル +{now.insertions} −{now.deletions}
          {stale}{' '}
        </Text>
        <Button key="review" label={`${names(reviewers)} でUX レビュー`} variant="primary" onPress={() => startReview($)} />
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
    const left = done === null ? [] : visibleFindings(done.findings, hidden)
    const isStale = done !== null && now?.key !== done.key
    const head =
      running !== null
        ? `実行中 ${clockText(running.elapsedS)} · ${running.lanes.map(laneText).join(' · ')}`
        : failed !== null
          ? `失敗: ${failed}`
          : done === null
            ? 'まだレビューしていません'
            : `${scopeLabel(done.scope)} · ${left.length}件${isStale ? ' · 古い' : ''}`

    return (
      <Box flexDirection="column">
        <Box>
          <Text bold wrap="truncate-end">
            {head}{' '}
          </Text>
          {running !== null ? (
            <Button key="cancel" label="中止" onPress={cancel} />
          ) : (
            now !== null && <Button key="review" label={`${names(reviewers)} でUX レビュー`} variant="primary" onPress={() => startReview($)} />
          )}
        </Box>
        {done !== null &&
          done.reviews.map(r => (
            <Text key={`r-${r.reviewer}`} dimColor wrap="truncate-end">
              {r.reviewer}（{r.count}件{r.isCut ? '・差分の一部のみ' : ''}）{r.summary === '' ? '' : `: ${r.summary}`}
            </Text>
          ))}
        {done !== null && (
          <Text key="intent" dimColor wrap="truncate-end">
            {intentText(done.intent)}
          </Text>
        )}
        {done !== null &&
          done.intent.brief !== '' &&
          done.intent.brief.split('\n').map((line, i) => (
            <Text key={`b-${i}`} dimColor wrap="truncate-end">
              {'  '}
              {line}
            </Text>
          ))}
        {done !== null &&
          done.failures.map(f => (
            <Text key={`x-${f.reviewer}`} color="red" wrap="truncate-end">
              {f.reviewer} 失敗: {f.error}
            </Text>
          ))}
        {done !== null &&
          left.map(f => (
            <Box flexDirection="column" key={`f-${f.id}`}>
              <Box>
                <Text color={SEVERITY_COLOR[f.severity]} dimColor={isStale} wrap="truncate-end">
                  {f.severity} {AXES[f.axis].label} {location(f)} {f.title}（{names(reviewersIn(f))}）{' '}
                </Text>
                <Button key={`fix-${f.id}`} label="直させる" onPress={() => fill($, [f], done.scope)} />
                <Button key={`drop-${f.id}`} label="却下" onPress={() => update($, dismissed, all => [...all, f.id])} />
              </Box>
              {f.opinions.map(o => (
                <Box flexDirection="column" key={`o-${f.id}-${o.reviewer}`}>
                  {[`${o.reviewer}: ${o.title}`, ...detailLines(o)].map((line, i) => (
                    <Text key={`o-${f.id}-${o.reviewer}-${i}`} dimColor wrap="wrap">
                      {i === 0 ? '  ' : '    '}
                      {line}
                    </Text>
                  ))}
                </Box>
              ))}
            </Box>
          ))}
        {done !== null &&
          AXIS_NAMES.map(axis => (
            <Box flexDirection="column" key={`axis-${axis}`}>
              <Text bold>
                {AXES[axis].label}（{left.filter(f => f.axis === axis).length}件）
              </Text>
              {done.reviews.map(r => {
                const isUnchecked = uncheckedIn(r.coverage).includes(axis)
                return (
                  <Text key={`axis-${axis}-${r.reviewer}`} dimColor={!isUnchecked} color={isUnchecked ? 'yellow' : undefined} wrap="wrap">
                    {'  '}
                    {r.reviewer}: {isUnchecked ? '未確認' : r.coverage[axis]}
                  </Text>
                )
              })}
            </Box>
          ))}
      </Box>
    )
  })
}
