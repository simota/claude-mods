import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Diff, Finding, IntentNote, Lane, Result, Reviewer, Run, Scope } from '../types'
import { AGENTS, agentsOf, askAgent, clockText, names, runControl } from './agents'
import { LENS } from './lens'
import { axisLabel, briefOf, briefPrompt, coveredIn, fixPrompt, location, mergeReviews, parseReview, reviewAsk, reviewersIn, uncheckedIn } from './reviewers'
import type { Handed, Intent, Review } from './reviewers'
import { commitsOf, scopeLabel, targetOf } from './target'

// The review mods hold this same file but for their own names in quotes (scripts/copies.ts): the engine reads an atom's
// plugin and a command's name from literals, in the file that uses them. What sets a mod apart is in lens.ts.
const PANE = 'perf-review'

const diff = atom({ plugin: 'perf-review', key: 'diff' } as const, null as Diff | null)
const run = atom({ plugin: 'perf-review', key: 'run' } as const, null as Run | null)
const result = atom({ plugin: 'perf-review', key: 'result' } as const, null as Result | null)
const error = atom({ plugin: 'perf-review', key: 'error' } as const, null as string | null)
const measurementError = atom({ plugin: 'perf-review', key: 'measurementError' } as const, null as string | null)
const dismissed = atom({ plugin: 'perf-review', key: 'dismissed' } as const, [] as string[])
const hiddenFor = atom({ plugin: 'perf-review', key: 'hiddenFor' } as const, null as string | null)

const SEVERITY_COLOR = { high: 'red', medium: 'yellow', low: 'gray' } as const

type Api = EngineInterface

// Set by register from the options; module-local, as a reload runs register again.
let timeoutMin = LENS.timeoutMin
let reviewers: Reviewer[] = [...AGENTS]
let isSessionIntent = true
// The run going on, or the last one: module-local, as its children die with the module anyway.
let control = runControl(timeoutMin)

/** Measures the diff again. The public state stays small; only the in-flight run owns the captured patch. */
async function refresh($: Api) {
  try {
    const isFirst = (await read($, diff)) === null && (await read($, result)) === null && (await read($, measurementError)) === null
    const now = await targetOf($, isFirst)
    await update($, diff, () => {
      if (now === null) return null
      const { files, insertions, deletions, changed, untracked } = now.changes
      return { key: now.key, scope: now.scope, files, insertions, deletions, ...LENS.diffFields([...changed, ...untracked]) }
    })
    await update($, measurementError, () => null)
    return now
  } catch (err) {
    await update($, diff, () => null)
    await update($, measurementError, () => `差分を確認できません: ${String(err).slice(0, 200)}`)
    return null
  }
}

const visibleFindings = (all: readonly Finding[], hidden: readonly string[]) => all.filter(f => !hidden.includes(f.id))

/** What a result did not cover: reviewers that failed, those that saw only part of the diff, and axes left unanswered. */
const partialNote = (done: Result) => {
  const failed = done.failures.map(f => f.reviewer)
  const cut = done.reviews.filter(r => r.isCut).map(r => r.reviewer)
  return [
    ...(failed.length === 0 ? [] : [`${names(failed)} 失敗`]),
    ...(cut.length === 0 ? [] : [`${names(cut)} は差分の一部のみ`]),
    ...done.reviews.flatMap(r => (uncheckedIn(r.coverage).length === 0 ? [] : [`${r.reviewer} は${uncheckedIn(r.coverage).length}観点が未確認`])),
  ]
    .map(note => ` · ${note}`)
    .join('')
}

/** A finding's axis before what follows it; '' in a review without axes. */
const labelled = (f: Finding, gap: string) => {
  const label = axisLabel(f.opinions[0]!)
  return label === undefined ? '' : `${label}${gap}`
}

/** What the reviewers were told the change is for, in a line. */
const intentText = (note: IntentNote) => {
  const from = [...(note.brief === '' ? [] : ['会話のブリーフ']), ...(note.commits === 0 ? [] : [`コミット${note.commits}件`])]
  return `意図: ${from.length === 0 ? 'なし' : from.join('・')}${note.briefSkipped === null ? '' : ` · 会話: ${note.briefSkipped}`}`
}

const laneText = (lane: Lane) => (lane.state === 'done' ? `${lane.reviewer} ✓` : lane.state === 'failed' ? `${lane.reviewer} ✗` : `${lane.reviewer}: ${lane.phase}`)

async function setStatus($: Api) {
  const r = await read($, run)
  if (r !== null) {
    const finished = r.lanes.filter(lane => lane.state !== 'running').length
    $.ui.status(`${LENS.icon} ${LENS.short} ${clockText(r.elapsedS)} (${finished}/${r.lanes.length})`)
    return
  }
  if ((await read($, measurementError)) !== null || (await read($, error)) !== null) {
    $.ui.status(`${LENS.icon} ${LENS.short} 失敗`)
    return
  }
  const done = await read($, result)
  const isStale = done !== null && (await read($, diff))?.key !== done.key
  $.ui.status(done === null ? undefined : `${LENS.icon} ${LENS.short} ${visibleFindings(done.findings, await read($, dismissed)).length}件${partialNote(done)}${isStale ? ' · 古い' : ''}`)
}

async function tickRun($: Api) {
  const now = await $.clock.now()
  await update($, run, r => (r === null ? r : { ...r, elapsedS: Math.round((now - r.startedAt) / 1000) }))
  await setStatus($)
}

const setLane = ($: Api, reviewer: Reviewer, lane: Partial<Lane>) =>
  update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(one => (one.reviewer === reviewer ? { ...one, ...lane } : one)) }))

type Outcome = { reviewer: Reviewer; review?: Review; error?: string; isCut?: boolean }

/**
 * What the change is meant to do, for every reviewer: the session's conversation, asked as a fork of itself for
 * a brief of the specification and the decisions, and the commit messages. A brief that cannot be had is said, not
 * fatal: the review goes on without it.
 */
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

/** One reviewer's answer, or why there is none. */
async function reviewWith($: Api, reviewer: Reviewer, scope: Scope, handed: Handed, intent: Intent): Promise<Outcome> {
  const { ask, isCut } = reviewAsk(reviewer, scope, $.plugin.root, handed, intent)
  const answer = await askAgent($, ask, control, phase => setLane($, reviewer, { phase }))
  let outcome: Outcome
  try {
    outcome = 'error' in answer ? { reviewer, error: answer.error } : { reviewer, review: parseReview(answer.message), isCut }
  } catch (err) {
    outcome = { reviewer, error: (err as Error).message }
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

  // Decided inside the write, so two presses before the redraw start one set of children.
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
  // A new run replaces the last one: its findings go now, not when (or if) the new ones arrive.
  await update($, result, () => null)
  await update($, dismissed, () => [])
  // Retrying is not recovery: cancellation must leave the last failure visible.
  await update($, hiddenFor, () => null)
  control = runControl(timeoutMin)

  const tick = $.clock.every(1000, () => void tickRun($))
  const limit = $.clock.after(timeoutMin * 60_000, control.timeOut)
  let outcomes: Outcome[]
  let intentNote: IntentNote
  try {
    // Gathered once, before any reviewer starts, so all three review against the same intent.
    await update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(lane => ({ ...lane, phase: '意図を整理中' })) }))
    const gathered = await intentOf($, target.scope, target.changes)
    intentNote = gathered.note
    await update($, run, r => (r === null ? r : { ...r, lanes: r.lanes.map(lane => ({ ...lane, phase: '起動中' })) }))
    outcomes = await Promise.all(chosen.map(reviewer => reviewWith($, reviewer, target.scope, target.changes, gathered.intent)))
  } finally {
    tick.cancel()
    limit.cancel()
  }

  if (!control.isCancelled) {
    const answered = outcomes.flatMap(o => (o.review === undefined ? [] : [{ reviewer: o.reviewer, review: o.review, isCut: o.isCut === true }]))
    const failures = outcomes.flatMap(o => (o.error === undefined ? [] : [{ reviewer: o.reviewer, error: o.error }]))
    if (answered.length === 0) {
      // No reviewer answered: nothing stands for a review, least of all an earlier one.
      await update($, error, () => failures.map(f => `${f.reviewer}: ${f.error}`).join(' / '))
    } else {
      const findings = mergeReviews(answered)
      const finishedAt = await $.clock.now()
      const reviews = answered.map(({ reviewer, review, isCut }) => ({ reviewer, summary: review.summary, count: review.opinions.length, isCut, coverage: review.coverage }))
      await update($, result, () => ({ key: target.key, scope: target.scope, findings, reviews, failures, intent: intentNote, finishedAt }))
      await update($, error, () => null)
      await update($, dismissed, () => [])
      const failed = failures.length === 0 ? '' : `（${names(failures.map(f => f.reviewer))} は失敗）`
      $.ui.toast(`${LENS.icon} ${LENS.title}: ${findings.length === 0 ? '指摘なし' : `${findings.length}件の指摘`}${failed}`)
    }
  }
  await update($, run, () => null)
  // A review is asynchronous: edits while it ran must not keep the old result current.
  await refresh($)
  await setStatus($)
}

async function failRun($: Api, err: unknown) {
  await update($, run, () => null)
  await update($, error, () => String(err).slice(0, 200))
  await setStatus($)
}

function startReview($: Api) {
  // Outlives the press that started it: the children's lives, ended by 中止, the timeout or the module.
  void review($).catch(err => failRun($, err))
}

const cancel = () => control.cancel()

async function fill($: Api, findings: readonly Finding[], scope: Scope) {
  await $.prompt.fill({ text: fixPrompt(findings, scope), mode: 'insert' })
}

async function openPane($: Api) {
  await $.ui.open({ id: PANE, title: LENS.title })
}

export const register: Register = (on, options) => {
  timeoutMin = typeof options.timeoutMin === 'number' && options.timeoutMin > 0 ? options.timeoutMin : LENS.timeoutMin
  reviewers = agentsOf(options.reviewers)
  isSessionIntent = options.sessionIntent !== false

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // A reload killed any child this module had: what it was doing is over.
    await update($, run, () => null)
    await $.command.register({ name: 'perf-diff', description: `${names(reviewers)} に${LENS.diffCommandText}（読み取り専用）` })
    await $.command.register({ name: 'perf-review', description: `${LENS.title}の指摘をペインで開く` })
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

  on('command.run', { command: 'perf-diff' }, async $ => {
    if ((await read($, run)) !== null) {
      return { text: `${LENS.title}はもう走っています。` }
    }
    startReview($)
    return { text: `${names(reviewers)} の${LENS.title}を始めました。結果は入力欄の上の帯と /${LENS.name} に出ます。` }
  })

  on('command.run', { command: 'perf-review' }, async $ => {
    await openPane($)
    return { text: `${LENS.title}のペインを開きました。` }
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
            {LENS.icon} {clockText(running.elapsedS)} · {running.lanes.map(laneText).join(' · ')}{' '}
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
            {LENS.icon} {LENS.title}失敗: {failed}{' '}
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
            {/* A partial result is not a clean one: a reviewer that failed found nothing only by not looking. */}
            <Text color={partial === '' ? 'green' : 'yellow'} wrap="truncate-end">
              {LENS.icon} {LENS.cleanText}（{names(done.reviews.map(r => r.reviewer))}）{partial}
              {said === '' ? '' : ` · ${said}`}{' '}
            </Text>
            {/* Reviewing the same diff again can bring back a failed reviewer or an axis, not the part a cut one missed. */}
            {(done.failures.length > 0 || done.reviews.some(r => uncheckedIn(r.coverage).length > 0)) && <Button key="again" label="再レビュー" onPress={() => startReview($)} />}
            {close}
          </Box>,
        )
      }
      return stack(
        <Box>
          <Text color={SEVERITY_COLOR[top.severity]} wrap="truncate-end">
            {LENS.icon} {top.severity} · {labelled(top, ' · ')}{location(top)} {top.title}（{names(reviewersIn(top))}）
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

    if (!LENS.isOffered(now) && done === null) return below

    const stale = done === null ? '' : ` · 前回の${done.findings.length}件は古い`
    return stack(
      <Box>
        <Text dimColor wrap="truncate-end">
          {LENS.icon} {LENS.unreviewedText}（{scopeLabel(now.scope)}） {now.files}ファイル +{now.insertions} −{now.deletions}
          {stale}{' '}
        </Text>
        <Button key="review" label={`${names(reviewers)} で${LENS.title}`} variant="primary" onPress={() => startReview($)} />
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
            now !== null && <Button key="review" label={`${names(reviewers)} で${LENS.title}`} variant="primary" onPress={() => startReview($)} />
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
          // Every finding: the engine scrolls the pane's body over a tree taller than it.
          left.map(f => (
            <Box flexDirection="column" key={`f-${f.id}`}>
              <Box>
                <Text color={SEVERITY_COLOR[f.severity]} dimColor={isStale} wrap="truncate-end">
                  {f.severity} {labelled(f, ' ')}{location(f)} {f.title}（{names(reviewersIn(f))}）{' '}
                </Text>
                <Button key={`fix-${f.id}`} label="直させる" onPress={() => fill($, [f], done.scope)} />
                <Button key={`drop-${f.id}`} label="却下" onPress={() => update($, dismissed, all => [...all, f.id])} />
              </Box>
              {f.opinions.map(o => (
                <Box flexDirection="column" key={`o-${f.id}-${o.reviewer}`}>
                  {LENS.paneLines(o).map((line, i) => (
                    <Text key={`o-${f.id}-${o.reviewer}-${i}`} dimColor wrap={LENS.paneWrap}>
                      {i === 0 ? '  ' : '    '}
                      {line}
                    </Text>
                  ))}
                </Box>
              ))}
            </Box>
          ))}
        {done !== null &&
          LENS.axes.map(axis => (
            <Box flexDirection="column" key={`axis-${axis.name}`}>
              <Text bold>
                {axis.label}（{left.filter(f => LENS.axisOf(f.opinions[0]!) === axis.name).length}件）
              </Text>
              {done.reviews.map(r => {
                const covered = coveredIn(r.coverage, axis.name)
                return (
                  <Text key={`axis-${axis.name}-${r.reviewer}`} dimColor={covered !== ''} color={covered === '' ? 'yellow' : undefined} wrap="wrap">
                    {'  '}
                    {r.reviewer}: {covered === '' ? '未確認' : covered}
                  </Text>
                )
              })}
            </Box>
          ))}
      </Box>
    )
  })
}
