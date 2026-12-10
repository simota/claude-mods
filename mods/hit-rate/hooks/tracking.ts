import type { HitBatch, HitHoldings, HitTable, HitTracker, HitVerdict } from '../types'

export const LAST_KEPT = 30
export type Verdict = Omit<HitVerdict, 'at'>
export type Transition = { holdings: HitHoldings; verdicts: readonly Verdict[] }

export const emptyTracker = (): HitTracker => ({
  holdings: {
    doneGate: 'idle', assertions: {}, seen: [], audit: null, recalls: {}, turn: 0,
    sources: { audit: 0, guard: 0, flag: 0, pendingErrors: 0, fixes: 0 },
  },
  nextBatch: 0, pending: [], table: {}, last: [],
})

/** Pure, and safe to re-evaluate inside atom.update: claiming and enqueueing are one write. */
export function capture(
  tracker: HitTracker,
  sessionId: string,
  at: number,
  decide: (holdings: HitHoldings) => Transition,
  repo?: string,
): HitTracker {
  const step = decide(tracker.holdings)
  if (step.verdicts.length === 0) return { ...tracker, holdings: step.holdings }
  const sequence = tracker.nextBatch + 1
  const batch: HitBatch = { sessionId, sequence, verdicts: step.verdicts.map(v => ({ ...v, at })), ...(repo === undefined ? {} : { repo }) }
  return { ...tracker, holdings: step.holdings, nextBatch: sequence, pending: [...tracker.pending, batch] }
}

/** Two flushers may save the same head; only its first acknowledgement changes session state. */
export function acknowledge(tracker: HitTracker, batch: HitBatch, table: HitTable): HitTracker {
  const head = tracker.pending[0]
  if (head?.sessionId !== batch.sessionId || head.sequence !== batch.sequence) return tracker
  return { ...tracker, pending: tracker.pending.slice(1), table, last: [...tracker.last, ...batch.verdicts].slice(-LAST_KEPT) }
}
