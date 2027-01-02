// What bug-review alone does; what every review mod does is in review.test.tsx.
import { describe, expect, test } from 'claude-code/testing'

import { AGENTS } from '../hooks/agents'
import { fixPrompt, mergeReviews, parseReview } from '../hooks/reviewers'
import { SAMPLE } from './sample'
import { answerOf, argvOf } from './world'

describe('bug-review', () => {
  test('every reviewer is told to leave out YAGNI, to report unconfirmed defects as such and to name the trigger', () => {
    for (const reviewer of AGENTS) {
      const prompt = argvOf(reviewer, { kind: 'uncommitted' }).at(-1)!
      expect(prompt).toContain('Not defects: over-engineering or YAGNI')
      expect(prompt).toContain('say in body which part is unconfirmed')
      expect(prompt).toContain('the concrete input or state that triggers the failure')
    }
  })

  test('the fix prompt has each finding reproduced before it is fixed, and one that does not reproduce set aside', () => {
    const review = parseReview(answerOf([{ file: 'a', line: 1, severity: 'high', title: 'x', ...SAMPLE.detail('y') }]))
    const text = fixPrompt(mergeReviews([{ reviewer: 'claude', review }]), { kind: 'uncommitted' })
    expect(text).toContain('再現するテスト')
    expect(text).toContain('再現できない指摘は直さず')
  })
})
