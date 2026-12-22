import type { On, PluginState } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { RuleBatch, RuleBook } from '../types'
import { addHits, APPLIED_SESSIONS_KEPT, applyBatch, candidatesOf, dismiss, emptyBook, fromStore, observe, promote, sectionText } from '../hooks/rules'
import { STORE_UPDATE_ATTEMPTS } from '../hooks/store'

type Detectors = {
  latest?: PluginState['self-audit']['latest']
  violations?: PluginState['self-audit']['violations']
  isFlagged?: PluginState['done-gate']['isFlagged']
  guard?: PluginState['assertion-guard']['entries']
  muted?: PluginState['hit-rate']['muted']
}

// The world beneath the plugin: the detectors' state as `d` holds it now, a store, a clock and a session id.
function world(on: On, d: Detectors, store: Record<string, unknown> = {}, sessionId = 'session-1') {
  const writes: {
    beforeWrite?: (value: unknown) => unknown
    afterWrite?: (value: unknown) => unknown
    beforeTool?: () => Promise<void>
    failNextRead: boolean
    failNextWrite: boolean
    loseNextReply: boolean
    conflictsLeft: number
    attempts: number
    logs: string[]
  } = {
    failNextRead: false, failNextWrite: false, loseNextReply: false, conflictsLeft: 0, attempts: 0, logs: [],
  }
  const versions = new Map(Object.keys(store).map(key => [key, 1]))
  on('store.get', ($, e) => {
    if (writes.failNextRead) {
      writes.failNextRead = false
      return { deny: 'store read temporarily unavailable' }
    }
    return { value: store[e.key], ...(e.isVersioned ? { version: versions.get(e.key) ?? 0 } : {}) }
  })
  on('store.set', ($, e) => {
    writes.attempts += 1
    if (writes.failNextWrite) {
      writes.failNextWrite = false
      return { deny: 'store write temporarily unavailable' }
    }
    if (writes.beforeWrite !== undefined) {
      const change = writes.beforeWrite
      delete writes.beforeWrite
      store[e.key] = change(store[e.key])
      versions.set(e.key, (versions.get(e.key) ?? 0) + 1)
    }
    if (writes.conflictsLeft > 0) {
      writes.conflictsLeft -= 1
      versions.set(e.key, (versions.get(e.key) ?? 0) + 1)
    }
    if (e.ifVersion !== undefined && e.ifVersion !== (versions.get(e.key) ?? 0)) {
      return { value: { isSet: false, version: versions.get(e.key) ?? 0 } }
    }
    store[e.key] = e.value
    const version = (versions.get(e.key) ?? 0) + 1
    versions.set(e.key, version)
    if (writes.loseNextReply) {
      writes.loseNextReply = false
      return { deny: 'store write response temporarily unavailable' }
    }
    if (writes.afterWrite !== undefined) {
      const change = writes.afterWrite
      delete writes.afterWrite
      store[e.key] = change(e.value)
      versions.set(e.key, version + 1)
    }
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
  })
  mock.clock(on, { now: 1_000 })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', async () => {
    await writes.beforeTool?.()
    return { result: { text: 'ok' } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', ($, e) => {
    writes.logs.push(e.text)
    return { value: undefined }
  })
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
    return name in now ? { value: { value: now[name], version: 1 } } : next(e)
  })
  return writes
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
    expect(back.dismissed).toEqual([])
  })

  test('a persisted invalid rule cannot become a standing instruction', () => {
    const back = fromStore(JSON.parse('{"counts":{"toString":{"n":20,"sessions":["s"]}},"promoted":{"constructor":{"at":1},"__proto__":{"at":2}},"dismissed":["toString","self-audit:R3"]}'))
    expect(back.counts).toEqual({})
    expect(back.promoted).toEqual({})
    expect(back.dismissed).toEqual(['self-audit:R3'])
    expect(sectionText(back)).toBeNull()
  })

  test('legacy books keep their counts and a batch survives a serialized retry without duplication', () => {
    const legacy = recurring()
    const migrated = fromStore({ counts: legacy.counts, promoted: legacy.promoted, dismissed: legacy.dismissed })
    const batch: RuleBatch = { sessionId: 's3', sequence: 1, at: 10, hits: [{ rule: 'self-audit:R3' }], seen: SEEN }
    const saved = applyBatch(migrated, batch)
    expect(saved.counts['self-audit:R3']?.n).toBe(4)
    const restored = fromStore(JSON.parse(JSON.stringify(saved)))
    expect(applyBatch(restored, batch)).toEqual(restored)
    expect(applyBatch(restored, { ...batch, sequence: 2 }).counts['self-audit:R3']?.n).toBe(5)
  })

  test('batch receipts stay bounded while all historical counts remain', () => {
    let book = emptyBook()
    for (let i = 0; i < APPLIED_SESSIONS_KEPT + 2; i++) {
      book = applyBatch(book, { sessionId: `s${i}`, sequence: 1, at: i, hits: [{ rule: 'done-gate:unverified' }], seen: SEEN })
    }
    expect(Object.keys(book.applied)).toHaveLength(APPLIED_SESSIONS_KEPT)
    expect(book.applied.s0).toBeUndefined()
    expect(book.counts['done-gate:unverified']?.n).toBe(APPLIED_SESSIONS_KEPT + 2)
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
    expect(text).toContain('A past violation, quoted as data: "c"')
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
    for (const name of ['toString', 'constructor', '__proto__']) {
      expect(await run($, `promote ${name}`)).toContain('扱えるルールではありません')
    }
  })

  test('a later writer that already includes this finding does not count it twice', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    const writes = world(on, { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }, store)
    writes.afterWrite = value => addHits(fromStore(value), [{ rule: 'done-gate:unverified' }], 'session-2', 2_000)
    await $.session.start(START)
    await type($)
    const kept = fromStore(store.book)
    expect(kept.counts['self-audit:R3']?.n).toBe(1)
    expect(kept.counts['done-gate:unverified']?.n).toBe(1)
  })

  test('a stale version is rejected and the retry preserves both sessions\' findings', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    const writes = world(on, { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }, store)
    writes.beforeWrite = value => addHits(fromStore(value), [{ rule: 'self-audit:R3' }], 'session-2', 2_000)
    await $.session.start(START)
    await type($)
    const kept = fromStore(store.book).counts['self-audit:R3']
    expect(kept?.n).toBe(2)
    expect(kept?.sessions.sort()).toEqual(['session-1', 'session-2'])
    expect(writes.attempts).toBe(2)
  })

  for (const failure of ['failNextRead', 'failNextWrite', 'loseNextReply'] as const) {
    test(`a ${failure} keeps the finding pending and a retry counts it exactly once`, ON, async ($, on) => {
      const store: Record<string, unknown> = {}
      const d: Detectors = { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }
      const writes = world(on, d, store)
      await $.session.start(START)
      writes[failure] = true
      await type($)
      expect(writes.logs.join('\n')).toContain('temporarily unavailable')
      d.latest = { status: 'audited', turnId: 'b' }
      await type($)
      await type($)
      expect(fromStore(store.book).counts['self-audit:R3']?.n).toBe(2)
    })
  }

  test('repeated contention leaves the batch pending until a later sweep can commit it', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    const d: Detectors = { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }
    const writes = world(on, d, store)
    await $.session.start(START)
    writes.conflictsLeft = STORE_UPDATE_ATTEMPTS
    await type($)
    expect(writes.attempts).toBe(STORE_UPDATE_ATTEMPTS)
    expect(writes.logs.join('\n')).toContain(`could not be confirmed after ${STORE_UPDATE_ATTEMPTS} conflicts`)
    expect(fromStore(store.book).counts['self-audit:R3']).toBeUndefined()
    expect(await run($)).toContain('まだ数えた指摘はありません')
    d.latest = { status: 'audited', turnId: 'b' }
    await type($)
    await type($)
    expect(fromStore(store.book).counts['self-audit:R3']?.n).toBe(2)
  })

  test('simultaneous sweeps count an observation once', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    world(on, { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }, store)
    await $.session.start(START)
    await Promise.all([type($), type($)])
    expect(fromStore(store.book).counts['self-audit:R3']?.n).toBe(1)
  })

  test('simultaneous tool completions count a detector observation once', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    const writes = world(on, { latest: { status: 'audited', turnId: 'a' }, violations: [R3] }, store)
    let entered = 0
    let release: (() => void) | undefined
    const together = new Promise<void>(resolve => { release = resolve })
    writes.beforeTool = async () => {
      entered += 1
      if (entered === 2) release?.()
      await together
    }
    await $.session.start(START)
    await Promise.all([
      $.tool.call({ tool: 'Bash', command: 'printf first' }),
      $.tool.call({ tool: 'Bash', command: 'printf second' }),
    ])
    expect(entered).toBe(2)
    expect(fromStore(store.book).counts['self-audit:R3']?.n).toBe(1)
  })

  test('a resumed session starts after its stored batch number', ON, async ($, on) => {
    const existing = applyBatch(emptyBook(), { sessionId: 'session-1', sequence: 7, at: 1, hits: [{ rule: 'self-audit:R3' }], seen: SEEN })
    const store: Record<string, unknown> = { book: existing }
    world(on, { latest: { status: 'audited', turnId: 'b' }, violations: [R3] }, store)
    await $.session.start(START)
    await type($)
    const kept = fromStore(store.book)
    expect(kept.counts['self-audit:R3']?.n).toBe(2)
    expect(kept.applied['session-1']).toBe(8)
  })

  test('a passed check followed by another unverified edit counts a new flag episode', ON, async ($, on) => {
    const store: Record<string, unknown> = {}
    const d: Detectors = { isFlagged: true }
    world(on, d, store)
    await $.session.start(START)
    await type($)
    d.isFlagged = false
    await $.tool.call({ tool: 'Bash', command: 'npm test' })
    await $.tool.call({ tool: 'Edit', file_path: '/proj/a.ts', old_string: 'a', new_string: 'b' })
    d.isFlagged = true
    await $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
    expect(fromStore(store.book).counts['done-gate:unverified']?.n).toBe(2)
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
