import { describe, expect, test } from 'bun:test'

import { addHits, applyBatch, emptyBook, fromStore, isPromotable, sectionText } from '../mods/rule-promote/hooks/rules'
import type { RuleBatch } from '../mods/rule-promote/types'

const batch = (sessionId: string): RuleBatch => ({
  sessionId,
  sequence: 1,
  at: 1,
  hits: [{ rule: 'self-audit:R3', quote: 'An assertion without evidence' }],
  seen: { auditTurn: 'turn-1', isFlagged: false, guardIds: [] },
})

describe('rule promotion persistence boundary', () => {
  test('unrecognized and inherited object keys cannot become standing rules', () => {
    for (const name of ['toString', 'constructor', '__proto__', 'self-audit:R9']) {
      expect(isPromotable(name)).toBe(false)
    }
    const stored = fromStore(JSON.parse('{"promoted":{"toString":{"at":1},"__proto__":{"at":1}}}'))
    expect(sectionText(stored)).toBeNull()
    expect(stored.promoted).toEqual({})
  })

  test('a batch applies once to a competing snapshot or an already acknowledged write', () => {
    const first = batch('first')
    const second = batch('second')
    const ours = applyBatch(emptyBook(), first)
    const staleWriter = applyBatch(emptyBook(), second)
    const followingWriter = applyBatch(ours, second)

    for (const observed of [staleWriter, followingWriter]) {
      const repaired = applyBatch(fromStore(JSON.parse(JSON.stringify(observed))), first)
      expect(repaired.counts['self-audit:R3']?.n).toBe(2)
      expect(repaired.counts['self-audit:R3']?.sessions.toSorted()).toEqual(['first', 'second'])
      expect(applyBatch(repaired, first)).toEqual(repaired)
    }
  })

  test('legacy stored counts survive the new retry receipt format', () => {
    const previous = addHits(emptyBook(), [{ rule: 'self-audit:R3' }], 'older', 0)
    const migrated = fromStore({ counts: previous.counts, promoted: {}, dismissed: [] })
    const updated = applyBatch(migrated, batch('current'))
    expect(updated.counts['self-audit:R3']?.n).toBe(2)
    expect(updated.applied).toEqual({ current: 1 })
  })
})
