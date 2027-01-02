// What a review with axes does. The review mods that have them hold this same file but for their own names in quotes
// (scripts/copies.ts).
import { describe, expect, test } from 'claude-code/testing'

import { AGENTS } from '../hooks/agents'
import { LENS } from '../hooks/lens'
import { parseReview } from '../hooks/reviewers'
import { COVERED } from './sample'
import { FINDINGS, START, answerOf, argvOf, band, clean, pane, setChildren, world } from './world'

const [first, second] = LENS.axes.map(axis => axis.name)
const lastField = LENS.fields.at(-1)!

describe('axes', () => {
  test('every reviewer is given every axis and what to look for in it', () => {
    for (const reviewer of AGENTS) {
      const prompt = argvOf(reviewer, { kind: 'uncommitted' }).at(-1)!
      for (const axis of LENS.axes) expect(prompt).toContain(`- ${axis.name}: ${axis.look}`)
    }
  })

  for (const [what, invalid] of [
    ['no coverage', JSON.stringify({ findings: [], summary: '' })],
    ['an axis missing from coverage', clean('', { ...COVERED, [first!]: undefined })],
    ['an axis covered by no text', clean('', { ...COVERED, [first!]: null })],
    ['an axis that does not exist', answerOf([{ ...FINDINGS.findings[1], axis: 'security' }])],
    ['a finding without one of its fields', answerOf([{ ...FINDINGS.findings[1], [lastField]: undefined }])],
  ] as const) {
    test(`rejects ${what} instead of reporting no findings`, () => {
      expect(() => parseReview(invalid)).toThrow(/形式/)
    })
  }

  test('an axis a reviewer left blank is named, and the clean result is not green', async ($, on) => {
    const w = world(on)
    setChildren(w, { answer: clean() })
    w.children.codex = { answer: clean('', { ...COVERED, [first!]: ' ', [second!]: '' }), stderr: '', code: 0 }
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    await ui.press({ key: 'review' })
    await w.clock.settle()
    const said = await ui.find({ type: 'Text', text: new RegExp(LENS.cleanText) })
    expect(said?.text).toContain('codex は2観点が未確認')
    expect(said?.text).not.toContain('claude は')
    expect(said?.props.color).toBe('yellow')
    expect(await ui.find({ key: 'again' })).toBeDefined()
    await ui.unmount()
    const view = await $.ui.mount(pane)
    expect(await view.findAll({ type: 'Text', text: /codex: 未確認/ })).toHaveLength(2)
    await view.unmount()
  })

  test('every axis answered by every reviewer with nothing found is a clean result', async ($, on) => {
    const w = world(on)
    setChildren(w, { answer: clean() })
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    await ui.press({ key: 'review' })
    await w.clock.settle()
    const said = await ui.find({ type: 'Text', text: new RegExp(LENS.cleanText) })
    expect(said?.props.color).toBe('green')
    expect(said?.text).not.toContain('未確認')
    await ui.unmount()
  })
})
