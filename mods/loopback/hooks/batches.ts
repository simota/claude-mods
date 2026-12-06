import type { LoopbackBatch, LoopbackBook } from '../types'
import { addOutcome, fromStore } from './findings'

export const APPLIED_SESSIONS_KEPT = 100

/** The original totals remain at the same keys; only receipt metadata is added. */
export function bookFromStore(value: unknown): LoopbackBook {
  const raw = typeof value === 'object' && value !== null && 'applied' in value ? value.applied : undefined
  const applied = typeof raw === 'object' && raw !== null
    ? Object.fromEntries(Object.entries(raw)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] > 0)
      .slice(-APPLIED_SESSIONS_KEPT))
    : {}
  return { ...fromStore(value), applied }
}

export function applyBatch(book: LoopbackBook, batch: LoopbackBatch): LoopbackBook {
  const previous = Object.hasOwn(book.applied, batch.sessionId) ? book.applied[batch.sessionId] ?? 0 : 0
  if (previous >= batch.sequence) return book
  return {
    ...addOutcome(book, batch.outcome),
    applied: Object.fromEntries([
      ...Object.entries(book.applied).filter(([sessionId]) => sessionId !== batch.sessionId),
      [batch.sessionId, batch.sequence] as [string, number],
    ].slice(-APPLIED_SESSIONS_KEPT)),
  }
}
