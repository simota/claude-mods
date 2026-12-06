import type { HitBatch, HitBook } from '../types'
import { addVerdicts, fromStore } from './verdicts'

export const APPLIED_SESSIONS_KEPT = 100

/** Existing plain tables migrate on their next write; the public table stays unchanged. */
export function bookFromStore(value: unknown): HitBook {
  if (typeof value !== 'object' || value === null || !('version' in value) || value.version !== 1 || !('table' in value)) {
    return { version: 1, table: fromStore(value), applied: {} }
  }
  const raw = 'applied' in value ? value.applied : undefined
  const applied = typeof raw === 'object' && raw !== null
    ? Object.fromEntries(Object.entries(raw)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] > 0)
      .slice(-APPLIED_SESSIONS_KEPT))
    : {}
  return { version: 1, table: fromStore(value.table), applied }
}

export function applyBatch(book: HitBook, batch: HitBatch): HitBook {
  const previous = Object.hasOwn(book.applied, batch.sessionId) ? book.applied[batch.sessionId] ?? 0 : 0
  if (previous >= batch.sequence) return book
  return {
    version: 1,
    table: addVerdicts(book.table, batch.verdicts),
    applied: Object.fromEntries([
      ...Object.entries(book.applied).filter(([sessionId]) => sessionId !== batch.sessionId),
      [batch.sessionId, batch.sequence] as [string, number],
    ].slice(-APPLIED_SESSIONS_KEPT)),
  }
}
