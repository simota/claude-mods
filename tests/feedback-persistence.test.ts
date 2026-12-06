import { describe, expect, test } from 'bun:test'

import { applyBatch as score, bookFromStore as scoresFromStore } from '../mods/hit-rate/hooks/batches'
import { mutedOf } from '../mods/hit-rate/hooks/verdicts'
import type { HitBatch } from '../mods/hit-rate/types'
import { acknowledge, capture, emptyTracker } from '../mods/hit-rate/hooks/tracking'
import { applyBatch as count, bookFromStore as outcomesFromStore } from '../mods/loopback/hooks/batches'
import { rateLine } from '../mods/loopback/hooks/findings'

const scored = (sessionId: string, verdict: 'tp' | 'fp'): HitBatch => ({
  sessionId, sequence: 1,
  verdicts: [{ rule: 'self-audit:R1', verdict, why: 'observed next reply', at: 1 }],
})

describe('feedback persistence contracts', () => {
  test('legacy score tables keep every rule and unknown count when receipts are introduced', () => {
    const legacy = {
      'self-audit:R1': { tp: 9, fp: 9, unknown: 4 },
      'zukan:recall': { tp: 2, fp: 3, unknown: 5 },
      'assertion-guard:removed': { tp: 7, fp: 6, unknown: 8 },
    }
    const stored = scoresFromStore(legacy)
    expect(stored.table).toEqual(legacy)
    expect(stored.applied).toEqual({})
    const next = score(stored, scored('first', 'tp'))
    expect(next.table['self-audit:R1']).toEqual({ tp: 10, fp: 9, unknown: 4 })
    expect(next.table['zukan:recall']).toEqual(legacy['zukan:recall'])
    expect(next.table['assertion-guard:removed']).toEqual(legacy['assertion-guard:removed'])
    expect(scoresFromStore(JSON.parse(JSON.stringify(next)))).toEqual(next)
  })

  test('a committed score retried after another writer cannot cross the mute threshold twice', () => {
    const legacy = { 'self-audit:R1': { tp: 9, fp: 9, unknown: 0 } }
    const first = scored('A', 'fp')
    const committed = score(scoresFromStore(legacy), first)
    const following = score(committed, scored('B', 'tp'))
    const restored = scoresFromStore(JSON.parse(JSON.stringify(following)))
    expect(score(restored, first)).toBe(restored)
    expect(restored.table['self-audit:R1']).toEqual({ tp: 10, fp: 10, unknown: 0 })
    expect(mutedOf(restored.table, 20, 0.5)).toEqual([])
    expect(score(restored, { ...first, sequence: 2 }).table['self-audit:R1']).toEqual({ tp: 10, fp: 11, unknown: 0 })
  })

  test('legacy loopback totals survive migration, serialization and a lost-response retry', () => {
    const first = { sessionId: 'A', sequence: 1, outcome: { fed: 1, repeated: 1 } }
    const old = { fed: 10, repeated: 2, checks: 4 }
    expect(outcomesFromStore(old)).toEqual({ ...old, applied: {} })
    const committed = count(outcomesFromStore(old), first)
    const following = count(committed, { sessionId: 'B', sequence: 1, outcome: { fed: 1, repeated: 0 } })
    const restored = outcomesFromStore(JSON.parse(JSON.stringify(following)))
    expect(count(restored, first)).toBe(restored)
    expect(restored).toEqual({ fed: 12, repeated: 3, checks: 6, applied: { A: 1, B: 1 } })
    expect(rateLine(restored)).toContain('3/12（25%、6回の照合')
  })

  test('receipt loading ignores invalid generations and safely retains a prototype-like session id', () => {
    const invalid = JSON.parse('{"applied":{"old":0,"negative":-1,"fraction":1.5,"text":"1","__proto__":2}}')
    const scores = scoresFromStore({ version: 1, table: {}, ...invalid })
    const outcomes = outcomesFromStore(invalid)
    expect(Object.entries(scores.applied)).toEqual([['__proto__', 2]])
    expect(Object.entries(outcomes.applied)).toEqual([['__proto__', 2]])
    expect(score(scores, { ...scored('__proto__', 'tp'), sequence: 2 })).toBe(scores)
    expect(count(outcomes, { sessionId: '__proto__', sequence: 2, outcome: { fed: 1, repeated: 1 } })).toBe(outcomes)
  })

  test('claiming a verdict retains it in the same transition and late acknowledgements cannot remove its successor', () => {
    const first = capture(emptyTracker(), 'session', 10, held => ({
      holdings: { ...held, doneGate: 'settled' },
      verdicts: [{ rule: 'done-gate:unverified', verdict: 'fp', why: 'a completed check passed' }],
    }))
    expect(first.holdings.doneGate).toBe('settled')
    expect(first.pending).toHaveLength(1)
    const second = capture(first, 'session', 11, held => ({
      holdings: { ...held, audit: { turnId: 'next', rules: [] } },
      verdicts: [{ rule: 'self-audit:R1', verdict: 'tp', why: 'next audited reply is clean' }],
    }))
    const head = second.pending[0]
    const tail = second.pending[1]
    if (head === undefined || tail === undefined) throw new Error('both captured observations must be pending')
    const firstTable = { 'done-gate:unverified': { tp: 0, fp: 1, unknown: 0 } }
    const firstAck = acknowledge(second, head, firstTable)
    expect(firstAck.pending).toEqual([tail])
    expect(acknowledge(firstAck, head, {})).toBe(firstAck)
    const finalTable = { ...firstTable, 'self-audit:R1': { tp: 1, fp: 0, unknown: 0 } }
    const final = acknowledge(firstAck, tail, finalTable)
    expect(final.pending).toEqual([])
    expect(final.last).toHaveLength(2)
    expect(acknowledge(final, head, {})).toBe(final)
    expect(final.table).toEqual(finalTable)
  })
})
