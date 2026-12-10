// The hand review of refute_by (b) in .genius/decisions/hit-rate.md: "a hand review of 20 random
// verdicts disagrees with the mod's verdict on more than 4". Before 0.2.0 only counts were kept, so
// no verdict could be reviewed; these tests hold the log, the draw, the judgements and the outcome.

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { HitBatch, HitLogEntry, HitReview } from '../types'
import { appendLog, emptyLog, entriesOf, judge, LOG_KEPT, logFromStore, redraw, REVIEW_SIZE, reviewFromStore, sample, standing } from '../hooks/review'
import { auditStep, recallStep } from '../hooks/verdicts'

const START = { cwd: '/proj', surface: 'terminal', isInteractive: true } as const
const ON = { options: { enabled: true, minN: 20, threshold: 0.5 } }
const KEY = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'

type World = {
  isFlagged: boolean
  isError: boolean
  text: string
  isPlaced: boolean
  opened: number
  toasts: string[]
  failWritesTo: string | undefined
  beforeWrite: ((key: string, value: unknown) => unknown) | undefined
  values: Record<string, unknown>
}

function world(on: On, initial: Record<string, unknown> = {}): World {
  const w: World = { isFlagged: false, isError: false, text: 'ok', isPlaced: true, opened: 0, toasts: [], failWritesTo: undefined, beforeWrite: undefined, values: { ...initial } }
  const versions = new Map(Object.keys(initial).map(key => [key, 1]))
  mock.clock(on, { now: Date.UTC(2026, 11, 10, 9, 0) })
  on('session.id', () => ({ value: 'session-1' }))
  on('session.repo', () => ({ value: { root: '/repo/app', remote: null, internal: false, name: null } }))
  on('session.cwd', () => ({ value: '/repo/app/src' }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => {
    w.opened += 1
    return { value: w.isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: 'no surface seats a pane' } }
  })
  on('ui.toast', ($, e) => {
    w.toasts.push(String(e.text))
    return { value: undefined }
  })
  on('state.get', ($, e, next) => {
    if (e.plugin === 'done-gate' && e.key === 'isFlagged') return { value: { value: w.isFlagged, version: 1 } } as never
    if (e.plugin !== 'hit-rate') return { value: { value: undefined, version: 1 } } as never
    return next(e)
  })
  on('tool.call', () => (w.isError ? { result: w.text, text: w.text, isError: true as const } : { result: w.text, text: w.text }))
  on('store.get', ($, e) => ({ value: w.values[e.key], ...(e.isVersioned ? { version: versions.get(e.key) ?? 0 } : {}) }))
  on('store.set', ($, e) => {
    if (w.failWritesTo === e.key) return { deny: 'store write temporarily unavailable' }
    if (w.beforeWrite !== undefined) {
      const write = w.beforeWrite
      w.beforeWrite = undefined
      w.values[e.key] = write(e.key, w.values[e.key])
      versions.set(e.key, (versions.get(e.key) ?? 0) + 1)
    }
    const current = versions.get(e.key) ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== current) return { value: { isSet: false, version: current } }
    w.values[e.key] = JSON.parse(JSON.stringify(e.value))
    versions.set(e.key, current + 1)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: current + 1 } }
  })
  return w
}

const run = async ($: Engine, args: string) =>
  (await $.command.run({ command: 'hit-rate', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })).text ?? ''

const pane = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') => $.ui.mount({
  plugin: 'hit-rate',
  surface,
  component: 'Pane',
  requestId: 'hit-rate-review',
  props: { title: 'hit-rate 手作業レビュー', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
})

const entry = (i: number, over: Partial<HitLogEntry> = {}): HitLogEntry => ({
  id: `s${i % 3}:${i}:0`, rule: i % 2 === 0 ? 'done-gate:unverified' : 'self-audit:R2', verdict: i % 4 === 0 ? 'fp' : 'tp',
  why: `why ${i}`, evidence: `evidence ${i}`, at: 1_000 + i, sessionId: `s${i % 3}`, repo: '/repo/app', ...over,
})
const logOf = (n: number) => ({ version: 1, entries: Array.from({ length: n }, (_, i) => entry(i)) })
const reviewIn = (w: World) => reviewFromStore(w.values.review)

describe('the log', () => {
  test('a decided verdict is logged with its evidence masked then clipped; unknown is not logged', () => {
    const batch: HitBatch = {
      sessionId: 's', sequence: 3, repo: '/r',
      verdicts: [
        { rule: 'done-gate:unverified', verdict: 'tp', why: 'w', evidence: `確認コマンド: GITHUB_TOKEN=${KEY} bun test ${'x'.repeat(600)}`, at: 5 },
        { rule: 'done-gate:unverified', verdict: 'unknown', why: 'w', at: 6 },
      ],
    }
    const [one, ...rest] = entriesOf(batch, '/fallback')
    expect(rest).toEqual([])
    expect(one?.id).toBe('s:3:0')
    expect(one?.repo).toBe('/r')
    expect(one?.evidence).not.toContain(KEY.slice(4, 20))
    expect(one?.evidence).toContain('bun test')
    expect(one?.evidence.length).toBeLessThanOrEqual(400)
  })

  test('the same batch appended twice is logged once; the log keeps the newest LOG_KEPT', () => {
    const batch: HitBatch = { sessionId: 's', sequence: 1, verdicts: [{ rule: 'r', verdict: 'fp', why: 'w', at: 1 }] }
    const once = appendLog(emptyLog(), entriesOf(batch, '/x'))
    expect(appendLog(once, entriesOf(batch, '/x'))).toBe(once)
    const full = logFromStore(logOf(LOG_KEPT + 7))
    expect(full.entries).toHaveLength(LOG_KEPT)
    expect(full.entries[0]?.id).toBe(entry(7).id)
    expect(logFromStore('garbage').entries).toEqual([])
    expect(logFromStore({ entries: [entry(1), { id: 3 }] }).entries).toHaveLength(1)
  })

  test('self-audit and zukan verdicts carry what decided them', () => {
    const first = auditStep(null, { status: 'audited', turnId: 'a' } as never, [{ rule: 'R1', quote: 'All done.', why: 'no check' }] as never)
    const next = auditStep(first.audit, { status: 'audited', turnId: 'b' } as never, [{ rule: 'R1', quote: 'Finished.', why: 'still none' }] as never)
    expect(next.verdicts[0]?.evidence).toContain('All done.')
    expect(next.verdicts[0]?.evidence).toContain('Finished.')
    // An audit held by 0.1.x has no quotes: the verdict still comes, with the rule as evidence.
    const legacy = auditStep({ turnId: 'a', rules: ['R3'] }, { status: 'audited', turnId: 'b' } as never, [] as never)
    expect(legacy.verdicts).toEqual([{ rule: 'self-audit:R3', verdict: 'tp', why: '次に監査された返信で違反が消えた', evidence: 'R3 の指摘 → 次の返信ではこのルールの違反なし' }])

    const held = { bun: { key: 'k', failed: 'bun test', suggested: 'bun install', openedAt: 1 } }
    const done = recallStep(held, {}, [{ key: 'k', fix: { command: 'rm -rf node_modules && bun install', isSandboxOff: false, repo: '/r', at: 2 } }] as never, 3)
    expect(done.verdicts[0]?.evidence).toBe('失敗: bun test · zukan が示した解決: bun install · 実際に通したコマンド: rm -rf node_modules && bun install')
  })
})

describe('the draw', () => {
  test('a sample is distinct entries of the log, at most REVIEW_SIZE, the same for the same seed', () => {
    const entries = logOf(60).entries
    for (const seed of [1, 2, 99, 1_765_000_000_000]) {
      const one = sample(entries, REVIEW_SIZE, seed)
      expect(one).toHaveLength(REVIEW_SIZE)
      expect(new Set(one.map(e => e.id)).size).toBe(REVIEW_SIZE)
      expect(one.every(e => entries.includes(e))).toBe(true)
      expect(sample(entries, REVIEW_SIZE, seed)).toEqual(one)
    }
    expect(sample(entries.slice(0, 5), REVIEW_SIZE, 1)).toHaveLength(5)
  })

  test('every logged verdict is about equally likely to be drawn, the oldest and newest included', () => {
    const entries = logOf(40).entries
    const hits = new Map<string, number>()
    const draws = 4_000
    for (let seed = 1; seed <= draws; seed += 1) for (const one of sample(entries, REVIEW_SIZE, seed * 7_919)) hits.set(one.id, (hits.get(one.id) ?? 0) + 1)
    // Each entry is drawn with probability 20/40: about 2000 of 4000 draws (sd ≈ 32).
    for (const one of entries) expect(Math.abs((hits.get(one.id) ?? 0) - draws / 2)).toBeLessThan(200)
  })

  test('a partly judged sample is kept unless forced; its result moves to the history when replaced', () => {
    const log = logFromStore(logOf(30))
    const first = redraw(reviewFromStore(undefined), log, 10, false).review
    const one = first.items[0]!
    const judged = judge(first, 10, one.id, 'disagree', 11)
    expect(redraw(judged, log, 20, false).outcome).toBe('unfinished')
    const forced = redraw(judged, log, 20, true)
    expect(forced.outcome).toBe('drawn')
    expect(forced.review.history).toEqual([{ drawnAt: 10, size: REVIEW_SIZE, judged: 1, disagree: 1, closedAt: 20 }])
    expect(redraw(reviewFromStore(undefined), emptyLog(), 5, false).outcome).toBe('empty')
    // A sample nobody judged measured nothing: replacing it leaves the history as it was.
    expect(redraw(forced.review, log, 30, false).review.history).toEqual(forced.review.history)
  })

  test('a judgement on a sample replaced meanwhile changes nothing', () => {
    const log = logFromStore(logOf(30))
    const review = redraw(reviewFromStore(undefined), log, 10, false).review
    expect(judge(review, 9, review.items[0]!.id, 'agree', 1)).toBe(review)
    expect(judge(review, 10, 'nope', 'agree', 1)).toBe(review)
  })

  test('refute_by (b): more than 4 of 20 disagreements refutes; 4 of 20 does not; under 20 cannot judge', () => {
    const log = logFromStore(logOf(30))
    let review: HitReview = redraw(reviewFromStore(undefined), log, 10, false).review
    review.items.forEach((one, i) => { review = judge(review, 10, one.id, i < 4 ? 'disagree' : 'agree', 1) })
    expect(standing(review)).toContain('(b) では反証されません')
    review = judge(review, 10, review.items[19]!.id, 'disagree', 2)
    expect(standing(review)).toContain('反証条件')
    // Five disagreements already refute before the rest are judged.
    let partial: HitReview = redraw(reviewFromStore(undefined), log, 11, false).review
    partial.items.slice(0, 5).forEach(one => { partial = judge(partial, 11, one.id, 'disagree', 1) })
    expect(standing(partial)).toContain('反証条件')
    const small = redraw(reviewFromStore(undefined), logFromStore(logOf(7)), 12, false).review
    expect(standing(small)).toContain('判断できません')
  })
})

describe('hit-rate review', () => {
  test('a verdict decided in one session is reviewable from another, with its evidence, and the judgements persist', ON, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    // Capability: a failing check after done-gate's flag is a tp verdict, logged with its command and output tail.
    w.isFlagged = true
    await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
    w.isError = true
    w.text = `Exit code 1\n(fail) parser > keeps the error position\n1 fail`
    await $.tool.call({ tool: 'Bash', command: `API_TOKEN=${KEY} bun test` })
    const log = logFromStore(w.values.verdicts)
    expect(log.entries).toHaveLength(1)
    expect(log.entries[0]).toMatchObject({ rule: 'done-gate:unverified', verdict: 'tp', repo: '/repo/app', sessionId: 'session-1' })
    expect(log.entries[0]?.evidence).toContain('bun test → 失敗: (fail) parser > keeps the error position / 1 fail')
    expect(log.entries[0]?.evidence).not.toContain(KEY.slice(4, 20))

    // Another session's log, as the store holds it, is drawn from.
    w.values.verdicts = { version: 1, entries: [...log.entries, ...logOf(29).entries] }
    const text = await run($, 'review')
    expect(text).toContain('0/20 件判定済み')
    const review = reviewIn(w)
    expect(review.items).toHaveLength(20)
    expect(review.population).toBe(30)

    const ui = await pane($)
    const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text).join('\n')
    expect(texts).toContain(review.items[0]!.evidence)
    await ui.press({ key: `disagree:${review.items[0]!.id}` })
    await ui.press({ key: `agree:${review.items[1]!.id}` })
    await ui.press({ key: `clear:${review.items[1]!.id}` })
    await ui.press({ key: `agree:${review.items[2]!.id}` })
    await ui.unmount()

    const saved = reviewIn(w)
    expect(saved.items.map(one => one.judgement ?? null).slice(0, 3)).toEqual(['disagree', null, 'agree'])
    // Reopened later (a new session reads the store): the same sample and judgements.
    const again = await run($, 'review')
    expect(again).toContain('2/20 件判定済み · 不一致 1')
    expect(reviewIn(w).drawnAt).toBe(saved.drawnAt)
    expect(await run($, '')).toContain('手作業レビュー: 2/20 件判定済み · 不一致 1')
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`the pane on ${surface} shows each sampled verdict with its evidence and the refute line`, ON, async ($, on) => {
      const w = world(on, { verdicts: logOf(25) })
      await $.session.start(START)
      await run($, 'review')
      const ui = await pane($, surface)
      for (const one of reviewIn(w).items.slice(0, 5)) await ui.press({ key: `disagree:${one.id}` })
      const texts = (await ui.findAll({ type: 'Text' })).map(one => one.text)
      expect(texts[0]).toContain('反証条件')
      expect(texts.some(text => text.startsWith('done-gate:unverified: 不一致') || text.startsWith('self-audit:R2: 不一致'))).toBe(true)
      expect(await ui.find({ type: 'Button', key: 'redraw' })).toBeUndefined()
      await ui.unmount()
    })
  }

  test('with no recorded verdict it says so and opens nothing', ON, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    expect(await run($, 'review')).toContain('まだ記録された判定がありません')
    expect(w.opened).toBe(0)
    expect(w.values.review).toBeUndefined()
  })

  test('where no pane is seated, the sample is given as text and judged by number', ON, async ($, on) => {
    const w = world(on, { verdicts: logOf(25) })
    w.isPlaced = false
    await $.session.start(START)
    const text = await run($, 'review')
    expect(text).toContain('ペインを出せない')
    expect(text.match(/手作業レビュー:/g)).toHaveLength(1)
    expect(text).toContain('1. [未判定]')
    expect(text).toContain('根拠: ')
    expect(await run($, 'review disagree 3')).toContain('3 を「✗ 間違っている」にしました。')
    expect(reviewIn(w).items[2]?.judgement).toBe('disagree')
    expect(await run($, 'review agree 21')).toContain('番号は 1〜20')
    expect(await run($, 'review clear 3')).toContain('0/20 件判定済み')
    expect(await run($, 'bogus')).toContain('使い方')
  })

  test('new keeps a half-judged sample unless forced, and forced keeps its result in the history', ON, async ($, on) => {
    const w = world(on, { verdicts: logOf(40) })
    await $.session.start(START)
    await run($, 'review')
    await run($, 'review disagree 1')
    const first = reviewIn(w).drawnAt
    expect(await run($, 'review new')).toContain('force')
    expect(reviewIn(w).drawnAt).toBe(first)
    await run($, 'review new force')
    expect(reviewIn(w).history).toHaveLength(1)
    expect(reviewIn(w).history[0]).toMatchObject({ judged: 1, disagree: 1, size: 20 })
    expect(await run($, 'review list')).toContain('これまでの抽出:')
  })

  test('a press on a sample another session redrew is not saved, and says so', ON, async ($, on) => {
    const w = world(on, { verdicts: logOf(40) })
    await $.session.start(START)
    await run($, 'review')
    const ui = await pane($)
    const id = reviewIn(w).items[0]!.id
    // Another session draws a new sample right before this press's write.
    w.beforeWrite = (key, value) => ({ ...reviewFromStore(value), drawnAt: 1, items: [] })
    await ui.press({ key: `agree:${id}` })
    await ui.unmount()
    expect(w.toasts.at(-1)).toContain('抽出し直されたため')
    expect(reviewIn(w).items).toEqual([])
  })

  test('a judgement that cannot be saved is told in a toast and left unjudged; pressed again it saves', ON, async ($, on) => {
    const w = world(on, { verdicts: logOf(40) })
    await $.session.start(START)
    await run($, 'review')
    const id = reviewIn(w).items[0]!.id
    const ui = await pane($)
    w.failWritesTo = 'review'
    await ui.press({ key: `disagree:${id}` })
    expect(w.toasts.at(-1)).toBe('手作業レビューの判定を保存できませんでした。もう一度押してください。')
    expect(reviewIn(w).items[0]?.judgement).toBeUndefined()
    w.failWritesTo = undefined
    await ui.press({ key: `disagree:${id}` })
    await ui.unmount()
    expect(reviewIn(w).items[0]?.judgement).toBe('disagree')
  })

  test('a credential in a failing check\'s output is masked before the tail is cut, so a cut never leaves its value bare', ON, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.isFlagged = true
    await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
    const secret = 'S3cr3tVa1ue' + 'Q'.repeat(20)
    w.isError = true
    w.text = `Exit code 1\npassword=${secret} ${'diagnostic '.repeat(15)}`
    await $.tool.call({ tool: 'Bash', command: 'bun test' })
    const [one] = logFromStore(w.values.verdicts).entries
    expect(one?.verdict).toBe('tp')
    expect(one?.evidence).not.toContain(secret.slice(0, 12))
  })

  test('a log write that fails leaves the verdict pending: counted once in the table, logged once on the retry', ON, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    w.isFlagged = true
    await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
    w.failWritesTo = 'verdicts'
    await $.tool.call({ tool: 'Bash', command: 'bun test' })
    expect(logFromStore(w.values.verdicts).entries).toHaveLength(0)
    w.failWritesTo = undefined
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
    expect(logFromStore(w.values.verdicts).entries.map(e => `${e.rule}:${e.verdict}`)).toEqual(['done-gate:unverified:fp'])
    expect(await run($, '')).toContain('done-gate:unverified  TP 0 / FP 1 / unknown 0')
  })

  test('the stored table keeps its 0.1.x shape, so an older hit-rate and loopback read it unchanged', ON, async ($, on) => {
    const w = world(on, { table: { version: 1, table: { 'self-audit:R1': { tp: 2, fp: 1, unknown: 0 } }, applied: {} } })
    await $.session.start(START)
    w.isFlagged = true
    await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
    await $.tool.call({ tool: 'Bash', command: 'bun test' })
    expect(Object.keys(w.values.table as object).sort()).toEqual(['applied', 'table', 'version'])
    expect((w.values.table as { table: unknown }).table).toEqual({
      'self-audit:R1': { tp: 2, fp: 1, unknown: 0 },
      'done-gate:unverified': { tp: 0, fp: 1, unknown: 0 },
    })
  })
})
