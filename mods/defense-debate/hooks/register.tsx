import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Debater, Diff, Hole, Lane, Result, Round, Run, Scope } from '../types'
import { AGENTS, agentsOf, askAgent, clockText, names, runControl } from './agents'
import {
  MAX_DIFF,
  SCHEMAS,
  STANDING_TEXT,
  challengeHoles,
  challengePrompt,
  closePrompt,
  countsText,
  defendHoles,
  defendPrompt,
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
  stanceText,
  standingOf,
} from './debate'
import type { Raised, SchemaName } from './debate'
import { commitsOf, diffInput, scopeLabel, targetOf } from './target'
import type { Target } from './target'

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
let debaters: Debater[] = [...AGENTS]
// The run going on, or the last one: module-local, as its children die with the module anyway.
let control = runControl(timeoutMin)

/** Measures the diff again. The public state stays small; only the in-flight run owns the captured patch. */
async function refresh($: Api) {
  try {
    const isFirst = (await read($, diff)) === null && (await read($, result)) === null && (await read($, measurementError)) === null
    const now = await targetOf($, isFirst)
    await update($, diff, () => (now === null ? null : { key: now.key, scope: now.scope, files: now.changes.files, insertions: now.changes.insertions, deletions: now.changes.deletions }))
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

/** One debater's schema-held answer, or why there is none, and whether it was handed only part of the diff. */
async function ask($: Api, debater: Debater, prompt: string, schema: SchemaName, changes: Target['changes']) {
  const { text, isCut } = diffInput(changes, MAX_DIFF[debater])
  const answer = await askAgent(
    $,
    {
      agent: debater,
      prompt,
      input: text,
      schema: { path: `${$.plugin.root}/hooks/${schema}.schema.json`, value: SCHEMAS[schema] },
      root: changes.root,
      pluginRoot: $.plugin.root,
      agyAgent: 'defense_debate',
      effort: 'medium',
    },
    control,
    phase => setLane($, debater, { phase }),
  )
  return { ...answer, isCut }
}

type Failures = Result['failures']

/** One round: every participant at once, each answer held to its schema; a failure fails that participant alone. */
async function roundOf<T>(
  $: Api,
  round: Round,
  asks: readonly { debater: Debater; prompt: string; schema: SchemaName; parse: (text: string) => T }[],
  changes: Target['changes'],
  failures: Failures,
  cut: Set<Debater>,
): Promise<{ debater: Debater; value: T }[]> {
  if (asks.length === 0 || control.isCancelled) return []
  await update($, run, r => (r === null ? r : { ...r, round, lanes: asks.map(({ debater }): Lane => ({ debater, state: 'running', phase: '起動中' })) }))
  await setStatus($)
  const answers = await Promise.all(
    asks.map(async ({ debater, prompt, schema, parse }) => {
      const asked = await ask($, debater, prompt, schema, changes)
      let value: T | undefined
      let why = 'error' in asked ? asked.error : undefined
      if ('message' in asked) {
        try {
          value = parse(asked.message)
        } catch (err) {
          why = (err as Error).message
        }
      }
      await setLane($, debater, { state: value === undefined ? 'failed' : 'done' })
      if (value === undefined) {
        if (!control.isCancelled) failures.push({ debater, round, error: why ?? 'error' })
        return []
      }
      if (asked.isCut) cut.add(debater)
      return [{ debater, value }]
    }),
  )
  return answers.flat()
}

/**
 * The three rounds. hunt: each debater alone. challenge: each that hunted judges every hole it did not raise and adds
 * what all missed. defend: each raiser of a hole someone disagreed with maintains or withdraws it.
 */
async function rounds($: Api, target: Target): Promise<Omit<Result, 'finishedAt'> | { error: string }> {
  const { scope, changes } = target
  const failures: Failures = []
  const cut = new Set<Debater>()
  const commits = await commitsOf($, scope)

  const hunted = await roundOf(
    $,
    'hunt',
    debaters.map(debater => ({ debater, prompt: huntPrompt(scope, debater, changes.root, commits.text), schema: 'hunt' as const, parse: parseHunt })),
    changes,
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
      prompt: challengePrompt(scope, debater, changes.root, others),
      schema: 'challenge' as const,
      parse: (text: string) => parseChallenge(text, others.map(h => h.label)),
    })),
    changes,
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
      prompt: defendPrompt(scope, debater, changes.root, own),
      schema: 'defend' as const,
      parse: (text: string) => parseDefend(text, own.map(h => h.label)),
    })),
    changes,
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
    cut: AGENTS.filter(d => cut.has(d)),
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
  control = runControl(timeoutMin)

  const tick = $.clock.every(1000, () => void tickRun($))
  const limit = $.clock.after(timeoutMin * 60_000, control.timeOut)
  let outcome: Awaited<ReturnType<typeof rounds>>
  try {
    outcome = await rounds($, target)
  } finally {
    tick.cancel()
    limit.cancel()
  }

  if (!control.isCancelled) {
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

const cancel = () => control.cancel()

async function fill($: Api, holes: readonly Hole[], scope: Scope) {
  await $.prompt.fill({ text: closePrompt(holes, scope), mode: 'insert' })
}

async function openPane($: Api) {
  await $.ui.open({ id: PANE, title: PANE_TITLE })
}

const holeLine = (hole: Hole) => `[${STANDING_TEXT[hole.standing]}] ${hole.severity} · ${location(hole)} ${hole.title}（${names(raisersOf(hole))}）`

export const register: Register = (on, options) => {
  timeoutMin = typeof options.timeoutMin === 'number' && options.timeoutMin > 0 ? options.timeoutMin : 30
  debaters = agentsOf(options.debaters)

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
