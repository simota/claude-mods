// What perf-review alone does; what every review mod does is in review.test.tsx, and what its axes do in axes.test.tsx.
import { describe, expect, test } from 'claude-code/testing'

import { AGENTS } from '../hooks/agents'
import { fixPrompt, mergeReviews, parseReview } from '../hooks/reviewers'
import { SAMPLE } from './sample'
import { START, answerOf, argvOf, band, pane, setChildren, world } from './world'

const FINDINGS = [
  { file: 'm.py', line: 5, severity: 'low', title: '毎回並べ替える', axis: 'recompute', trigger: '描画のたび', cost: 'O(n log n)', fix: '一度だけ並べる' },
  { file: 'm.py', line: 4, severity: 'high', title: '1件ごとにクエリ', axis: 'io', trigger: 'GET /items が全件を回る', cost: '1 + N クエリ', fix: 'IN でまとめる' },
]

describe('perf-review', () => {
  test('every reviewer is held to performance and to the call path behind a cost', () => {
    for (const reviewer of AGENTS) {
      const prompt = argvOf(reviewer, { kind: 'uncommitted' }).at(-1)!
      expect(prompt).toContain('Review performance only')
      expect(prompt).toContain('follow its callers up to the entry point')
      expect(prompt).toContain('Not findings: micro-optimisations')
    }
  })

  test('the pane gives each finding its trigger, cost and fix, and each axis its count and what was checked', async ($, on) => {
    const w = world(on)
    setChildren(w, { answer: answerOf(FINDINGS) })
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    await ui.press({ key: 'review' })
    await w.clock.settle()
    expect((await ui.find({ type: 'Text', text: /1件ごとにクエリ/ }))?.text).toContain('high · I/O 往復 · m.py:4')
    await ui.unmount()
    const view = await $.ui.mount(pane)
    expect(await view.findAll({ type: 'Text', text: /発生条件: GET \/items が全件を回る/ })).toHaveLength(3)
    expect(await view.findAll({ type: 'Text', text: /コスト: 1 \+ N クエリ/ })).toHaveLength(3)
    expect(await view.findAll({ type: 'Text', text: /直し方: IN でまとめる/ })).toHaveLength(3)
    expect(await view.find({ type: 'Text', text: 'I/O 往復（1件）' })).toBeDefined()
    expect(await view.find({ type: 'Text', text: 'メモリ（0件）' })).toBeDefined()
    expect(await view.findAll({ type: 'Text', text: /LIMIT 100 を確認/ })).toHaveLength(3)
    await view.unmount()
  })

  test('the fix prompt has each cost measured before and after, and one that makes no difference set aside', () => {
    const review = parseReview(answerOf([{ file: 'a', line: 1, severity: 'high', title: 'x', ...SAMPLE.detail('y') }]))
    const text = fixPrompt(mergeReviews([{ reviewer: 'claude', review }]), { kind: 'uncommitted' })
    expect(text).toContain('直す前に測って確かめてください')
    expect(text).toContain('同じ条件で測り直して')
    expect(text).toContain('計測で差が出ない指摘は直さず')
  })
})
