import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { HitAssertion, HitTracker } from '../types'
import { applyBatch, bookFromStore } from './batches'
import { completionOf, editClock, verificationVerdict } from './execution'
import { STORE_UPDATE_ATTEMPTS, updateStored } from './store'
import { acknowledge, capture, emptyTracker } from './tracking'
import type { Transition, Verdict } from './tracking'
import { auditStep, DEFAULT_THRESHOLD, guardRules, marksOf, mutedOf, recallStep, reportLines, revertedRules, thresholdOf, withoutRules } from './verdicts'

const STORE_KEY = 'table'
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

const drop = <T>(all: Readonly<Record<string, T>>, ids: readonly string[]): Record<string, T> =>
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
    await update($, tracker, current => acknowledge(current, batch, saved.table))
  }
  await publish($, gate)
}

/** Native hooks can overlap: atom.update owns both the claim and the retained outbox. */
async function observe($: EngineInterface, gate: Gate, decide: (held: HitTracker['holdings']) => Transition): Promise<void> {
  const [sessionId, at] = await Promise.all([$.session.id(), $.clock.now()])
  await update($, tracker, current => capture(current, sessionId, at, decide))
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
    const claimed: string[] = []
    for (const [id, rules] of undone) {
      const one = assertions[id]
      if (one === undefined) continue
      const settled = rules.filter(rule => one.rules.includes(rule))
      claimed.push(...settled)
      const left = withoutRules(one, settled)
      if (left === null) delete assertions[id]
      else assertions[id] = left
    }
    return { holdings: { ...held, assertions }, verdicts: claimed.map(rule => ({ rule, verdict: 'tp', why: '弱めた編集が元に戻された' })) }
  })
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
    await $.command.register({ name: 'hit-rate', description: '検出 mod の各ルールの的中率（TP/FP/unknown）と、loopback が返すのをやめたルールを表示' })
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
                ? { rule: 'done-gate:unverified', verdict: 'tp', why: 'フラグ後の最初の確認コマンドが失敗' }
                : { rule: 'done-gate:unverified', verdict: 'fp', why: 'フラグ後の最初の確認コマンドが一発で成功' }],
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
      const standing = ids.flatMap(id => held.assertions[id]?.rules ?? [])
      return {
        holdings: { ...held, assertions: drop(held.assertions, ids) },
        verdicts: standing.map(rule => ({ rule, verdict: 'fp', why: '確認後も弱めた編集がそのまま残った' })),
      }
    }).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
    return done
  })

  on('session.end', async ($, e, next) => {
    if (isEnabled) await closeSession($, gate).catch(err => $.ui.log(`hit-rate: ${String(err)}`, { to: 'debug' }))
    return next(e)
  })

  on('command.run', { command: 'hit-rate' }, async $ => {
    const state = isEnabled ? '有効' : '無効（/plugin configure hit-rate で有効化）'
    const now = bookFromStore(await $.store.get(STORE_KEY)).table
    return {
      text: [
        `hit-rate: ${state}（n≥${minN} で precision < ${Math.round(gate.threshold * 100)}% のルールは loopback が返さない）`,
        ...(threshold.ignored === undefined ? [] : [`threshold ${threshold.ignored} は 0〜1 の範囲外のため無視し、既定の ${DEFAULT_THRESHOLD} を使っています。`]),
        ...reportLines(now, mutedOf(now, minN, gate.threshold), (await read($, tracker)).last, minN),
      ].join('\n'),
    }
  })
}
