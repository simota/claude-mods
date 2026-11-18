import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { RuleBook } from '../types'
import { addHits, candidatesOf, dismiss, emptyBook, fromStore, observe, promote, sectionText } from '../hooks/rules'

type Detectors = {
  latest?: { status: string; turnId?: string }
  violations?: { rule: string; quote: string; why: string }[]
  isFlagged?: boolean
  guard?: { id: string; at: number; path: string; findings: { kind: string; path: string; before?: string; after?: string }[]; isReviewed: boolean }[]
  muted?: string[]
}

// The world beneath the plugin: the detectors' state as `d` holds it now, a store, a clock and a session id.
function world(on: On, d: Detectors, store: Record<string, unknown> = {}, sessionId = 'session-1'): void {
  mock.store(on, store)
  mock.clock(on, { now: 1_000 })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude Code.', scope: 'shared' as const }] }))
  on('state.get', ($, e, next) => {
    const now: Record<string, unknown> = {
      'self-audit.latest': d.latest,
      'self-audit.violations': d.violations,
      'done-gate.isFlagged': d.isFlagged,
      'assertion-guard.entries': d.guard,
      'hit-rate.muted': d.muted,
    }
    const name = `${e.plugin}.${e.key}`
    return name in now ? ({ value: { value: now[name], version: 1 } } as never) : next(e)
  })
}

const START = { cwd: '/proj', surface: 'terminal', isInteractive: true } as const
const ON = { options: { enabled: true, minCount: 2, minSessions: 2 } }
const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const COMPOSE = { model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] } as const

const type = ($: Engine, text = 'next') => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
const run = async ($: Engine, args = '') =>
  (await $.command.run({ command: 'rule-promote', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })).text
const composed = async ($: Engine) => (await $.prompt.compose(COMPOSE)).sections

const R3 = { rule: 'R3', quote: 'The API returns 404 on a missing key.', why: 'not verified' }
const SEEN = { auditTurn: null, isFlagged: false, guardIds: [] }

// A book where self-audit R3 has been flagged three times across two sessions.
function recurring(): RuleBook {
  let book = emptyBook()
  book = addHits(book, [{ rule: 'self-audit:R3', quote: 'a', why: 'w' }], 's1', 1)
  book = addHits(book, [{ rule: 'self-audit:R3', quote: 'b', why: 'w' }], 's2', 2)
  return addHits(book, [{ rule: 'self-audit:R3', quote: 'c', why: 'w' }], 's2', 3)
}

describe('counting', () => {
  test('an audited reply counts each of its rules once, and the same reply never twice', () => {
    const first = observe(SEEN, { latest: { status: 'audited', turnId: 'a' }, violations: [R3, { ...R3, quote: 'again' }, { rule: 'R9', quote: 'x', why: 'y' }], isFlagged: false, entries: [] })
    expect(first.hits.map(h => h.rule)).toEqual(['self-audit:R3'])
    expect(observe(first.seen, { latest: { status: 'audited', turnId: 'a' }, violations: [R3], isFlagged: false, entries: [] }).hits).toEqual([])
    expect(observe(first.seen, { latest: { status: 'pending', turnId: 'b' }, violations: [], isFlagged: false, entries: [] }).hits).toEqual([])
  })

  test('done-gate counts when its flag rises, not while it stands', () => {
    const up = observe(SEEN, { latest: undefined, violations: undefined, isFlagged: true, entries: undefined })
    expect(up.hits.map(h => h.rule)).toEqual(['done-gate:unverified'])
    expect(observe(up.seen, { latest: undefined, violations: undefined, isFlagged: true, entries: undefined }).hits).toEqual([])
    const down = observe(up.seen, { latest: undefined, violations: undefined, isFlagged: false, entries: undefined })
    expect(observe(down.seen, { latest: undefined, violations: undefined, isFlagged: true, entries: undefined }).hits).toHaveLength(1)
  })

  test('assertion-guard counts each entry once, per kind', () => {
    const entry = { id: 'e1', at: 1, path: '/w/a.test.ts', isReviewed: false, findings: [
      { kind: 'removed' as const, path: '/w/a.test.ts', before: 'expect(a).toBe(1)' },
      { kind: 'removed' as const, path: '/w/a.test.ts', before: 'expect(b).toBe(2)' },
      { kind: 'skipped' as const, path: '/w/a.test.ts', after: 'it.skip(' },
    ] }
    const first = observe(SEEN, { latest: undefined, violations: undefined, isFlagged: false, entries: [entry] })
    expect(first.hits.map(h => h.rule)).toEqual(['assertion-guard:removed', 'assertion-guard:skipped'])
    expect(observe(first.seen, { latest: undefined, violations: undefined, isFlagged: false, entries: [entry] }).hits).toEqual([])
  })

  test('a session counts once per rule, examples are masked and only the latest kept', () => {
    let book = emptyBook()
    for (let i = 0; i < 5; i++) book = addHits(book, [{ rule: 'self-audit:R3', quote: `q${i} GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789`, why: 'w' }], 's1', i)
    const row = book.counts['self-audit:R3']
    expect(row?.n).toBe(5)
    expect(row?.sessions).toEqual(['s1'])
    expect(row?.examples.map(x => x.quote.slice(0, 2))).toEqual(['q2', 'q3', 'q4'])
    expect(JSON.stringify(row)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  })

  test('an unknown rule is not counted, and a stored book with junk reads back clean', () => {
    expect(addHits(emptyBook(), [{ rule: 'zukan:recall' }], 's', 1).counts).toEqual({})
    const back = fromStore({ counts: { 'self-audit:R3': { n: 'x', sessions: [1, 's'], examples: [null, { quote: 'q' }] } }, promoted: { r: 5 }, dismissed: [1, 'd'] })
    expect(back.counts['self-audit:R3']).toEqual({ n: 0, sessions: ['s'], examples: [{ quote: 'q', why: '', at: 0 }], lastAt: 0 })
    expect(back.promoted).toEqual({})
    expect(back.dismissed).toEqual(['d'])
  })
})

describe('promotion', () => {
  test('a rule is offered once flagged often enough in enough sessions, and not when muted or decided', () => {
    const book = recurring()
    expect(candidatesOf(book, [], 3, 2).map(c => c.rule)).toEqual(['self-audit:R3'])
    expect(candidatesOf(book, [], 4, 2)).toEqual([])
    expect(candidatesOf(book, [], 3, 3)).toEqual([])
    expect(candidatesOf(book, ['self-audit:R3'], 3, 2)).toEqual([])
    expect(candidatesOf(promote(book, 'self-audit:R3', 9), [], 3, 2)).toEqual([])
    expect(candidatesOf(dismiss(book, 'self-audit:R3'), [], 3, 2)).toEqual([])
  })

  test('the section names each standing rule with its latest example; a dismissed one leaves it', () => {
    const book = promote(recurring(), 'self-audit:R3', 9)
    const text = sectionText(book)
    expect(text).toContain('Do not assert files, APIs, configs or behaviour as fact')
    expect(text).toContain('Earlier example: "c"')
    expect(sectionText(dismiss(book, 'self-audit:R3'))).toBeNull()
    expect(sectionText(emptyBook())).toBeNull()
  })
})

describe('in a session', () => {
  test('counts what the detectors flag at each prompt and reports it', ON, async ($, on) => {
    const d: Detectors = { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }
    world(on, d)
    await $.session.start(START)
    await type($)
    d.isFlagged = true
    await type($)
    const text = await run($)
    expect(text).toContain('self-audit:R3: 1 回 / 1 セッション')
    expect(text).toContain('done-gate:unverified: 1 回 / 1 セッション')
    expect(text).toContain('常設ルール: なし')
  })

  test('the system prompt carries nothing until a rule is promoted, and then from the next session', ON, async ($, on) => {
    const store: Record<string, unknown> = { book: recurring() }
    world(on, {}, store)
    await $.session.start(START)
    expect((await composed($)).map(s => s.id)).toEqual(['intro'])
    expect(await run($, 'promote self-audit:R3')).toContain('常設ルールにしました')
    // This session's prompt stays as it was sent.
    expect((await composed($)).map(s => s.id)).toEqual(['intro'])
    expect(await run($, 'text')).toContain('Do not assert files')
  })

  test('a promoted rule stored earlier is in the prompt, last and on the session side', ON, async ($, on) => {
    world(on, {}, { book: promote(recurring(), 'self-audit:R3', 9) })
    await $.session.start(START)
    const sections = await composed($)
    expect(sections.map(s => `${s.id}:${s.scope}`)).toEqual(['intro:shared', 'rule-promote:rules:session'])
    expect(sections[1]?.text).toContain('# Standing rules (rule-promote)')
  })

  test('a bad rule name is refused', ON, async ($, on) => {
    world(on, {})
    await $.session.start(START)
    expect(await run($, 'promote zukan:recall')).toContain('扱えるルールではありません')
  })

  test('off, nothing is counted and nothing reaches the prompt', { options: { enabled: false } }, async ($, on) => {
    world(on, { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }, { book: promote(recurring(), 'self-audit:R3', 9) })
    await $.session.start(START)
    await type($)
    expect((await composed($)).map(s => s.id)).toEqual(['intro'])
    expect(await run($)).toContain('無効')
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`the ${surface} band offers a recurring rule: 常設にする promotes it, あとで puts it off for the session`, ON, async ($, on) => {
      world(on, {}, { book: recurring() })
      await $.session.start(START)
      const ui = await $.ui.mount({ plugin: 'rule-promote', surface, ...BAND })
      expect(await ui.find({ type: 'Text', text: /「未確認の断定 \(self-audit R3\)」が 2 セッションで 3 回指摘/ })).toBeDefined()
      await ui.press({ key: 'later' })
      expect(await ui.find({ type: 'Text', text: /未確認の断定/ })).toBeUndefined()
      await ui.unmount()
      expect(await run($)).toContain('昇格の候補（2 回以上・2 セッション以上）: 未確認の断定')
    })

    test(`the ${surface} band: 常設にする makes the rule standing and the band goes`, ON, async ($, on) => {
      world(on, {}, { book: recurring() })
      await $.session.start(START)
      const ui = await $.ui.mount({ plugin: 'rule-promote', surface, ...BAND })
      await ui.press({ key: 'promote' })
      expect(await ui.find({ type: 'Text', text: /未確認の断定/ })).toBeUndefined()
      await ui.unmount()
      expect(await run($)).toContain('常設ルール: 未確認の断定')
    })
  }

  test('a rule hit-rate muted is never offered', ON, async ($, on) => {
    world(on, { muted: ['self-audit:R3'] }, { book: recurring() })
    await $.session.start(START)
    const ui = await $.ui.mount({ plugin: 'rule-promote', surface: 'terminal', ...BAND })
    expect(await ui.find({ type: 'Text', text: /未確認の断定/ })).toBeUndefined()
    await ui.unmount()
  })
})
