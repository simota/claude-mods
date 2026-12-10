import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { HitAssertion, HitJudgement, HitReview, HitTracker } from '../types'
import { applyBatch, bookFromStore } from './batches'
import { completionOf, editClock, verificationVerdict } from './execution'
import { maskedOf } from './mask'
import { STORE_UPDATE_ATTEMPTS, updateStored } from './store'
import { acknowledge, capture, emptyTracker } from './tracking'
import type { Transition, Verdict } from './tracking'
import { appendLog, emptyReview, entriesOf, itemLines, logFromStore, markOf, redraw, reviewFromStore, reviewText, standing, disagreementsByRule } from './review'
import { judge as judgeReview } from './review'
import { auditStep, DEFAULT_THRESHOLD, guardEvidence, guardRules, marksOf, mutedOf, recallStep, reportLines, revertedRules, thresholdOf, withoutRules } from './verdicts'

const STORE_KEY = 'table'
const LOG_KEY = 'verdicts'
const REVIEW_KEY = 'review'
const PANE = 'hit-rate-review'
const reviewRef = { plugin: 'hit-rate', key: 'review' } as const
const tracker = atom({ plugin: 'hit-rate', key: 'tracker' } as const, emptyTracker())
const tableRef = { plugin: 'hit-rate', key: 'table' } as const
const mutedRef = { plugin: 'hit-rate', key: 'muted' } as const
const lastRef = { plugin: 'hit-rate', key: 'last' } as const
const doneRef = { plugin: 'hit-rate', key: 'doneGate' } as const
const assertionsRef = { plugin: 'hit-rate', key: 'assertions' } as const
const seenRef = { plugin: 'hit-rate', key: 'seen' } as const
const auditRef = { plugin: 'hit-rate', key: 'audit' } as const
const recallsRef = { plugin: 'hit-rate', key: 'recalls' } as const
const turnRef = { plugin: 'hit-rate', key: 'turn' } as const

// The detectors' values, read only: their owners alone write them.
const flagged = { plugin: 'done-gate', key: 'isFlagged' } as const
const guardEntries = { plugin: 'assertion-guard', key: 'entries' } as const
const auditLatest = { plugin: 'self-audit', key: 'latest' } as const
const auditViolations = { plugin: 'self-audit', key: 'violations' } as const
const zukanPending = { plugin: 'zukan', key: 'pending' } as const
const zukanEntries = { plugin: 'zukan', key: 'entries' } as const

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
type Gate = { minN: number; threshold: number }

// Where verdicts are decided, kept with each logged verdict; set at session.start (a reload runs it again).
let repo = ''

async function repoOf($: EngineInterface): Promise<string> {
  try {
    return (await $.session.repo())?.root ?? (await $.session.cwd())
  } catch {
    return ''
  }
}

const drop = <T,>(all: Readonly<Record<string, T>>, ids: readonly string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([id]) => !ids.includes(id)))

/** Read the destination version before the source, so an older publication cannot land last. */
async function mirror<T>(
  $: EngineInterface,
  select: (current: HitTracker) => T,
  get: () => Promise<{ version: number }>,
  set: (value: T, version: number) => Promise<{ isSet: boolean }>,
): Promise<void> {
  for (let attempt = 0; attempt < STORE_UPDATE_ATTEMPTS; attempt += 1) {
    const held = await get()
    const current = await read($, tracker)
    const wrote = await set(select(current), held.version)
    if (wrote.isSet) return
  }
  throw new Error('hit-rate state publication conflicted; the tracker remains authoritative')
}

function publish($: EngineInterface, gate: Gate): Promise<unknown> {
  return Promise.all([
    mirror($, current => current.table, () => $.state.get(tableRef), (value, ifVersion) => $.state.set(tableRef, value, { ifVersion })),
    mirror($, current => mutedOf(current.table, gate.minN, gate.threshold), () => $.state.get(mutedRef), (value, ifVersion) => $.state.set(mutedRef, value, { ifVersion })),
    mirror($, current => current.last, () => $.state.get(lastRef), (value, ifVersion) => $.state.set(lastRef, value, { ifVersion })),
    mirror($, current => current.holdings.doneGate, () => $.state.get(doneRef), (value, ifVersion) => $.state.set(doneRef, value, { ifVersion })),
    mirror($, current => current.holdings.assertions, () => $.state.get(assertionsRef), (value, ifVersion) => $.state.set(assertionsRef, value, { ifVersion })),
    mirror($, current => current.holdings.seen, () => $.state.get(seenRef), (value, ifVersion) => $.state.set(seenRef, value, { ifVersion })),
    mirror($, current => current.holdings.audit, () => $.state.get(auditRef), (value, ifVersion) => $.state.set(auditRef, value, { ifVersion })),
    mirror($, current => current.holdings.recalls, () => $.state.get(recallsRef), (value, ifVersion) => $.state.set(recallsRef, value, { ifVersion })),
    mirror($, current => current.holdings.turn, () => $.state.get(turnRef), (value, ifVersion) => $.state.set(turnRef, value, { ifVersion })),
  ])
}

async function flush($: EngineInterface, gate: Gate): Promise<void> {
  for (;;) {
    const batch = (await read($, tracker)).pending[0]
    if (batch === undefined) break
    const saved = await updateStored($, STORE_KEY, bookFromStore, current => applyBatch(current, batch))
    // Idempotent by entry id: a batch whose acknowledgement was lost is not logged twice. A failed
    // log write leaves the batch pending, and the table, already applied, does not count it again.
    await updateStored($, LOG_KEY, logFromStore, log => appendLog(log, entriesOf(batch, repo)))
    await update($, tracker, current => acknowledge(current, batch, saved.table))
  }
  await publish($, gate)
}

/** Native hooks can overlap: atom.update owns both the claim and the retained outbox. */
async function observe($: EngineInterface, gate: Gate, decide: (held: HitTracker['holdings']) => Transition): Promise<void> {
  const [sessionId, at] = await Promise.all([$.session.id(), $.clock.now()])
  await update($, tracker, current => capture(current, sessionId, at, decide, repo === '' ? undefined : repo))
  await flush($, gate)
}

/** Bring observations up to the detectors without consuming a verdict before it is queued. */
async function sweep($: EngineInterface, gate: Gate): Promise<void> {
  const [isFlagged, entries, latest, violations, pendingErrors, book] = await Promise.all([
    $.state.get(flagged), $.state.get(guardEntries), $.state.get(auditLatest),
    $.state.get(auditViolations), $.state.get(zukanPending), $.state.get(zukanEntries),
  ])
  const known = (await read($, tracker)).holdings.seen
  const opened: Record<string, HitAssertion> = {}
  for (const entry of entries.value ?? []) {
    if (known.includes(entry.id)) continue
    const text = await $.fs.read(entry.path).then(String).catch(() => undefined)
    if (text !== undefined) opened[entry.id] = { path: entry.path, rules: guardRules(entry.findings), marks: marksOf(entry.findings, text) }
  }
  const now = await $.clock.now()
  await observe($, gate, held => {
    const assertions = { ...held.assertions }
    let seen = held.seen
    for (const entry of entries.version < held.sources.guard ? [] : entries.value ?? []) {
      const prepared = opened[entry.id]
      if (!seen.includes(entry.id) && prepared !== undefined) {
        assertions[entry.id] = prepared
        seen = [...seen, entry.id].slice(-200)
      }
      const one = assertions[entry.id]
      if (entry.isReviewed && one !== undefined && one.reviewedTurn === undefined) assertions[entry.id] = { ...one, reviewedTurn: held.turn }
    }
    const audited = latest.version < held.sources.audit
      ? { audit: held.audit, verdicts: [] }
      : auditStep(held.audit, latest.value, violations.value)
    const recalled = pendingErrors.version < held.sources.pendingErrors || book.version < held.sources.fixes
      ? { recalls: held.recalls, verdicts: [] }
      : recallStep(held.recalls, pendingErrors.value, book.value, now)
    const isCurrentFlag = isFlagged.version >= held.sources.flag
    let doneGate = held.doneGate
    if (isCurrentFlag) {
      if (isFlagged.value !== true) doneGate = 'idle'
      else if (doneGate === 'idle') doneGate = 'open'
    }
    const dismissed: Verdict[] = isCurrentFlag && isFlagged.value !== true && held.doneGate === 'open'
      ? [{ rule: 'done-gate:unverified', verdict: 'unknown', why: '確認コマンドを見ないまま帯が消えた' }]
      : []
    return {
      holdings: {
        ...held, assertions, seen, audit: audited.audit, recalls: recalled.recalls,
        doneGate,
        sources: {
          audit: Math.max(held.sources.audit, latest.version),
          guard: Math.max(held.sources.guard, entries.version),
          flag: Math.max(held.sources.flag, isFlagged.version),
          pendingErrors: Math.max(held.sources.pendingErrors, pendingErrors.version),
          fixes: Math.max(held.sources.fixes, book.version),
        },
      },
      verdicts: [...dismissed, ...audited.verdicts, ...recalled.verdicts],
    }
  })
}

async function checkReverts($: EngineInterface, gate: Gate, paths: readonly string[] | 'all'): Promise<void> {
  const open = Object.entries((await read($, tracker)).holdings.assertions).filter(([, one]) => paths === 'all' || paths.includes(one.path))
  const undone: [string, string[]][] = []
  for (const [id, one] of open) {
    const text = await $.fs.read(one.path).then(String).catch(() => undefined)
    const rules = text === undefined ? [] : revertedRules(one, text)
    if (rules.length > 0) undone.push([id, rules])
  }
  if (undone.length === 0) return
  await observe($, gate, held => {
    const assertions = { ...held.assertions }
    const claimed: Verdict[] = []
    for (const [id, rules] of undone) {
      const one = assertions[id]
      if (one === undefined) continue
      const settled = rules.filter(rule => one.rules.includes(rule))
      claimed.push(...settled.map(rule => ({ rule, verdict: 'tp' as const, why: '弱めた編集が元に戻された', evidence: guardEvidence(one, rule) })))
      const left = withoutRules(one, settled)
      if (left === null) delete assertions[id]
      else assertions[id] = left
    }
    return { holdings: { ...held, assertions }, verdicts: claimed }
  })
}

/**
 * The failing check's last output lines, so a person can tell whether the edits caused the failure.
 * Each line is masked whole before any is cut: a cut first could drop `password=` and keep its value.
 */
function failureTail(ran: { text?: string }): string {
  const lines = (ran.text ?? '').split('\n').map(line => maskedOf(line.trim())).filter(line => line !== '' && !/^Exit code \d+$/.test(line))
  const tail = lines.slice(-3).join(' / ')
  return tail === '' ? '' : `: ${tail.length > 200 ? `…${tail.slice(-199)}` : tail}`
}

// ---- the hand review --------------------------------------------------------------------------

// This module's review writes run one after another, each on the version it read: a press in
// another session between the read and the write makes the change run again on what it stored.
let reviewQueue: Promise<unknown> = Promise.resolve()

function changeReview($: EngineInterface, change: (review: HitReview) => HitReview): Promise<HitReview> {
  const run = reviewQueue.then(async () => {
    const saved = await updateStored($, REVIEW_KEY, reviewFromStore, change)
    await $.state.set(reviewRef, saved)
    return saved
  })
  reviewQueue = run.catch(() => undefined)
  return run
}

async function loadReview($: EngineInterface): Promise<HitReview> {
  const review = reviewFromStore(await $.store.get(REVIEW_KEY))
  await $.state.set(reviewRef, review)
  return review
}

const EMPTY_LOG = 'まだ記録された判定がありません。hit-rate が有効な間に TP か FP と判定されたものが記録されます（unknown は対象外。0.2.0 より前の判定は件数だけで、個々の記録はありません）。'

/** Draws a sample: what happened, in a line for the command's answer. */
async function draw($: EngineInterface, isForced: boolean): Promise<string> {
  const [log, at] = await Promise.all([$.store.get(LOG_KEY).then(logFromStore), $.clock.now()])
  const seen: { outcome: string } = { outcome: 'empty' }
  await changeReview($, review => {
    const step = redraw(review, log, at, isForced)
    seen.outcome = step.outcome
    return step.review
  })
  if (seen.outcome === 'unfinished') return '判定の途中の抽出があるため、抽出し直していません。続けるか、捨てて抽出し直すなら /hit-rate review new force。'
  if (seen.outcome === 'empty') return EMPTY_LOG
  return '記録済みの判定から無作為に抽出しました。'
}

/** Marks one sampled verdict; a failed save is said, never shown as done. */
async function mark($: EngineInterface, drawnAt: number, id: string, judgement: HitJudgement | null): Promise<boolean> {
  try {
    const at = await $.clock.now()
    let isStale = false
    await changeReview($, review => {
      isStale = review.drawnAt !== drawnAt || !review.items.some(one => one.id === id)
      return judgeReview(review, drawnAt, id, judgement, at)
    })
    if (isStale) $.ui.toast('この抽出は別のセッションで抽出し直されたため、判定を保存していません。')
    return !isStale
  } catch (err) {
    $.ui.log(`hit-rate: review: ${String(err)}`, { to: 'debug' })
    $.ui.toast('手作業レビューの判定を保存できませんでした。もう一度押してください。')
    return false
  }
}

const JUDGEMENTS: Record<string, HitJudgement | null> = { agree: 'agree', disagree: 'disagree', clear: null }

const USAGE = [
  '使い方:',
  '/hit-rate — ルールごとの TP / FP / unknown と precision',
  '/hit-rate review — 記録済みの判定から無作為に 20 件を抽出し、ペインで合っているか間違っているかを付ける（決定記録の refute_by (b)）',
  '/hit-rate review list — 抽出した判定と根拠をテキストで表示',
  '/hit-rate review agree|disagree|clear <番号> — 判定を付ける・消す',
  '/hit-rate review new [force] — 抽出し直す（判定の途中なら force が必要）',
].join('\n')

async function reviewCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const [verb = '', arg = ''] = words
  if (verb in JUDGEMENTS) {
    const review = await loadReview($)
    const n = Number(arg)
    const one = Number.isInteger(n) ? review.items[n - 1] : undefined
    if (one === undefined) return review.items.length === 0 ? EMPTY_LOG : `番号は 1〜${review.items.length} で指定してください。\n${USAGE}`
    const isSaved = await mark($, review.drawnAt, one.id, JUDGEMENTS[verb] ?? null)
    if (!isSaved) return '判定を保存していません。'
    const now = await loadReview($)
    const after = now.items[n - 1]
    return [`${n} を「${after === undefined ? '' : markOf(after)}」にしました。`, standing(now)].join('\n')
  }
  if (verb === 'list') return reviewText(await loadReview($))
  if (verb !== '' && verb !== 'new') return USAGE
  let said = ''
  const held = await loadReview($)
  if (verb === 'new' || held.items.length === 0) said = await draw($, arg === 'force')
  const review = await loadReview($)
  if (review.items.length === 0) return said
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'hit-rate 手作業レビュー' })
  return [
    ...(said === '' ? [] : [said]),
    ...(isPlaced
      ? [standing(review), 'ペインで各判定に「合っている」か「間違っている」を付けてください。']
      : ['この画面にはペインを出せないため、テキストで示します。', reviewText(review)]),
  ].join('\n')
}

async function closeSession($: EngineInterface, gate: Gate): Promise<void> {
  await observe($, gate, held => {
    const why = 'セッション終了まで判定できなかった'
    const verdicts: Verdict[] = []
    if (held.doneGate === 'open') verdicts.push({ rule: 'done-gate:unverified', verdict: 'unknown', why })
    for (const one of Object.values(held.assertions)) verdicts.push(...one.rules.map(rule => ({ rule, verdict: 'unknown' as const, why })))
    for (const rule of held.audit?.rules ?? []) verdicts.push({ rule: `self-audit:${rule}`, verdict: 'unknown', why })
    const waiting = Object.keys(held.recalls).length
    for (let i = 0; i < waiting; i += 1) verdicts.push({ rule: 'zukan:recall', verdict: 'unknown', why })
    return { holdings: { ...held, doneGate: 'idle', assertions: {}, audit: null, recalls: {} }, verdicts }
  })
}

export const register: Register = (on, options) => {
  const editing = editClock()
  const isEnabled = options.enabled === true
  const minN = typeof options.minN === 'number' && options.minN > 0 ? options.minN : 20
  const threshold = thresholdOf(options.threshold)
  const gate: Gate = { minN, threshold: threshold.value }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'hit-rate',
      description: '検出 mod の各ルールの的中率（TP/FP/unknown）と、loopback が返すのをやめたルールを表示（review で判定を無作為抽出して手で確かめる）',
      argumentHint: '[review [list|new|agree N|disagree N|clear N]]',
    })
    repo = await repoOf($)
    await loadReview($).catch(err => $.ui.log(`hit-rate: review: ${String(err)}`, { to: 'debug' }))
    if (isEnabled) {
      const [stored, sessionId] = await Promise.all([$.store.get(STORE_KEY).then(bookFromStore), $.session.id()])
      const applied = Object.hasOwn(stored.applied, sessionId) ? stored.applied[sessionId] ?? 0 : 0
      await update($, tracker, current => ({ ...current, table: stored.table, nextBatch: Math.max(current.nextBatch, applied) }))
      await publish($, gate)
    }
    return next(e)
  })

  // A downstream loopback hook sees at worst the previous published verdict.
  on('prompt.submit', async ($, e, next) => {
    if (isEnabled) await sweep($, gate).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    if (isEnabled && e.agentId === undefined) {
      await update($, tracker, current => ({ ...current, holdings: { ...current.holdings, turn: current.holdings.turn + 1 } }))
      await mirror($, current => current.holdings.turn, () => $.state.get(turnRef), (value, ifVersion) => $.state.set(turnRef, value, { ifVersion }))
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (!isEnabled) return next(e)
    const tool = String(e.tool)
    const isBash = tool === 'Bash'
    if (!isBash && !EDIT_TOOLS.includes(tool)) return next(e)
    const edit = isBash ? undefined : editing.begin()
    try {
      await sweep($, gate).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
      const ticket = editing.snapshot()
      const ran = await next(e)
      if (ran.deny !== undefined) return ran
      try {
        const input = e as unknown as Record<string, unknown>
        const completion = completionOf({ run_in_background: input.run_in_background === true }, ran)
        const verdict = isBash && typeof input.command === 'string' ? verificationVerdict(input.command, completion) : 'unknown'
        if (verdict !== 'unknown') {
          await observe($, gate, held => {
            if (held.doneGate !== 'open' || !editing.isCurrent(ticket)) return { holdings: held, verdicts: [] }
            return {
              holdings: { ...held, doneGate: 'settled' },
              verdicts: [verdict === 'failed'
                ? { rule: 'done-gate:unverified', verdict: 'tp', why: 'フラグ後の最初の確認コマンドが失敗', evidence: `確認コマンド: ${String(input.command)} → 失敗${failureTail(ran)}` }
                : { rule: 'done-gate:unverified', verdict: 'fp', why: 'フラグ後の最初の確認コマンドが一発で成功', evidence: `確認コマンド: ${String(input.command)} → 成功` }],
            }
          })
        }
        if (ran.isError !== true && (!isBash || completion.kind === 'success')) {
          const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : undefined
          if (isBash) await checkReverts($, gate, 'all')
          else if (path !== undefined) await checkReverts($, gate, [path])
        }
      } catch (err) {
        $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' })
      }
      return ran
    } finally {
      edit?.finish()
    }
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!isEnabled || e.agentId !== undefined) return done
    await observe($, gate, held => {
      const ids = Object.keys(held.assertions).filter(id => (held.assertions[id]?.reviewedTurn ?? held.turn) < held.turn)
      const verdicts: Verdict[] = ids.flatMap(id => {
        const one = held.assertions[id]
        return one === undefined ? [] : one.rules.map(rule => ({ rule, verdict: 'fp' as const, why: '確認後も弱めた編集がそのまま残った', evidence: guardEvidence(one, rule) }))
      })
      return { holdings: { ...held, assertions: drop(held.assertions, ids) }, verdicts }
    }).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
    return done
  })

  on('session.end', async ($, e, next) => {
    if (isEnabled) await closeSession($, gate).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
    return next(e)
  })

  on('command.run', { command: 'hit-rate' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(word => word !== '')
    if (words[0] === 'review') return { text: await reviewCommand($, words.slice(1)) }
    if (words.length > 0) return { text: USAGE }
    const state = isEnabled ? '有効' : '無効（/plugin configure hit-rate で有効化）'
    const now = bookFromStore(await $.store.get(STORE_KEY)).table
    return {
      text: [
        `hit-rate: ${state}（n≥${minN} で precision < ${Math.round(gate.threshold * 100)}% のルールは loopback が返さない）`,
        ...(threshold.ignored === undefined ? [] : [`threshold ${threshold.ignored} は 0〜1 の範囲外のため無視し、既定の ${DEFAULT_THRESHOLD} を使っています。`]),
        ...reportLines(now, mutedOf(now, minN, gate.threshold), (await read($, tracker)).last, minN),
        standing(reviewFromStore(await $.store.get(REVIEW_KEY))),
      ].join('\n'),
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const review = (await $.state.get(reviewRef)).value ?? emptyReview()
    const judged = review.items.filter(one => one.judgement !== undefined).length
    const canRedraw = judged === 0 || judged === review.items.length
    return (
      <Box flexDirection="column">
        <Text bold>{standing(review)}</Text>
        {review.items.length === 0 && <Text dimColor>{EMPTY_LOG}</Text>}
        {review.items.length > 0 && (
          <Text dimColor>{`記録済みの判定 ${review.population} 件から無作為に ${review.items.length} 件。根拠を読み、hit-rate の判定（TP: 指摘は正しかった / FP: 指摘は誤りだった）が合っているかを付けてください。`}</Text>
        )}
        {disagreementsByRule(review).map(line => <Text key={`rule:${line}`} color="red">{line}</Text>)}
        {review.items.map((one, i) => {
          const [head = '', why = '', evidence = ''] = itemLines(one, i + 1)
          return (
            <Box key={one.id} flexDirection="column" marginTop={1}>
              <Text bold color={one.judgement === 'disagree' ? 'red' : one.judgement === 'agree' ? 'green' : undefined}>{head}</Text>
              <Text>{why}</Text>
              <Text dimColor>{evidence}</Text>
              <Box flexDirection="row">
                <Button key={`agree:${one.id}`} label="合っている" onPress={() => mark($, review.drawnAt, one.id, 'agree')} />
                <Button key={`disagree:${one.id}`} label="間違っている" onPress={() => mark($, review.drawnAt, one.id, 'disagree')} />
                {one.judgement !== undefined && <Button key={`clear:${one.id}`} label="取り消す" onPress={() => mark($, review.drawnAt, one.id, null)} />}
              </Box>
            </Box>
          )
        })}
        {review.items.length > 0 && canRedraw && (
          <Box flexDirection="row" marginTop={1}>
            <Button key="redraw" label="抽出し直す" onPress={async () => {
              try {
                $.ui.toast(await draw($, false))
              } catch (err) {
                $.ui.log(`hit-rate: review: ${String(err)}`, { to: 'debug' })
                $.ui.toast('抽出し直せませんでした。もう一度押してください。')
              }
            }} />
          </Box>
        )}
      </Box>
    )
  })
}
