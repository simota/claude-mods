import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { HandoffSnapshot } from '../types'
import { agoOf, briefOf, clipAsk, fromStore, keep, ROOTS_KEPT, snapshotOf, summaryOf } from '../hooks/brief'

const ROOT = '/repo/app'
const HOUR = 3_600_000

type Others = {
  todos?: { id: string; text: string; project: string; sessionId: string; createdAt: number; isDone: boolean }[]
  ledger?: { id: string; at: number; kind: string; label: string; source: string; isOk: boolean; outcome: string; undo: string; reversibility: string; undoState: string; sessionId: string }[]
  isFlagged?: boolean
  checks?: Record<string, { isRed: boolean; at: number; dir: string }>
}

type World = { filled: string[]; toasts: string[]; isFillRefused?: boolean; race?: (value: unknown) => unknown }

function world(on: On, o: Others, store: Record<string, unknown> = {}, { sessionId = 'session-2', now = 10 * HOUR } = {}): World {
  const w: World = { filled: [], toasts: [] }
  on('store.get', ($, e) => ({ value: store[e.key] }) as never)
  on('store.set', ($, e) => {
    store[e.key] = e.value
    const race = w.race
    if (race !== undefined) {
      w.race = undefined
      store[e.key] = race(e.value)
    }
    return { value: undefined }
  })
  on('ui.toast', ($, e) => {
    w.toasts.push(String(e.text))
    return { value: undefined }
  })
  mock.clock(on, { now })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId }))
  on('session.repo', () => ({ value: { root: ROOT, remote: null, internal: false, name: null } }))
  on('session.cwd', () => ({ value: `${ROOT}/src` }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('prompt.fill', ($, e) => {
    if (w.isFillRefused === true) return { isFilled: false, refusal: 'dialog' } as never
    w.filled.push(e.text)
    return { isFilled: true } as never
  })
  on('state.get', ($, e, next) => {
    const now: Record<string, unknown> = {
      'todo-agent.open': o.todos,
      'side-effect-ledger.entries': o.ledger,
      'done-gate.isFlagged': o.isFlagged,
      'kachi.checks': o.checks,
    }
    const name = `${e.plugin}.${e.key}`
    return name in now ? ({ value: { value: now[name], version: 1 } } as never) : next(e)
  })
  return w
}

const START = { cwd: ROOT, surface: 'terminal', isInteractive: true } as const
const BAND = {
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

const type = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
const endTurn = ($: Engine) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
const run = async ($: Engine, args = '') =>
  (await $.command.run({ command: 'handoff', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } })).text

const TODO = { id: 't', text: 'add a regression test for the parser', project: ROOT, sessionId: 's', createdAt: 1, isDone: false }
const PUSH = { id: 'p', at: 1, kind: 'push', label: 'git push origin main', source: 'git push', isOk: true, outcome: 'ok', undo: 'git push --force-with-lease origin <prev>:main', reversibility: 'manual', undoState: 'unchecked', sessionId: 's' }

function earlier(over: Partial<HandoffSnapshot> = {}): HandoffSnapshot {
  return { sessionId: 'session-1', root: ROOT, at: 7 * HOUR, ask: 'パーサのエラー位置を直して', turns: 4, todos: [TODO.text], effects: [{ label: PUSH.label, undo: PUSH.undo }], isUnverified: true, red: ['pnpm test @ .'], ...over }
}

describe('snapshot', () => {
  test('keeps open todos, unchecked successful side effects and red checks only', () => {
    const snap = snapshotOf(
      { sessionId: 's', root: ROOT, at: 1, ask: 'go', turns: 2 },
      {
        todos: [TODO, { ...TODO, id: 'd', text: 'done one', isDone: true }],
        ledger: [PUSH, { ...PUSH, id: 'c', label: 'checked', undoState: 'confirmed' }, { ...PUSH, id: 'f', label: 'failed', isOk: false }] as never,
        isFlagged: true,
        checks: { 'pnpm test @ .': { isRed: true, at: 1, dir: '.', firstFailAt: 1, failRuns: 1, scope: [], isCredited: false }, 'tsc @ .': { isRed: false, at: 1, dir: '.' } },
      },
    )
    expect(snap.todos).toEqual([TODO.text])
    expect(snap.effects).toEqual([{ label: PUSH.label, undo: PUSH.undo }])
    expect(snap.red).toEqual(['pnpm test @ .'])
    expect(snap.isUnverified).toBe(true)
  })

  test('the ask is masked and cut, and the store keeps the newest repositories', () => {
    const ask = clipAsk(`deploy with GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 ${'x'.repeat(400)}`)
    expect(ask).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
    expect(ask.length).toBeLessThanOrEqual(300)
    let all: Record<string, HandoffSnapshot> = {}
    for (let i = 0; i < ROOTS_KEPT + 3; i++) all = keep(all, earlier({ root: `/r${i}`, at: i }))
    expect(Object.keys(all)).toHaveLength(ROOTS_KEPT)
    expect(all['/r0']).toBeUndefined()
    expect(all[`/r${ROOTS_KEPT + 2}`]).toBeDefined()
  })

  test('a stored entry without an ask or a session is dropped; junk fields read back empty', () => {
    const back = fromStore({ '/a': { sessionId: 's', ask: '' }, '/b': { ask: 'x' }, '/c': { sessionId: 's', ask: 'go', todos: [1, 'one'], effects: [null, { label: 'l' }] } })
    expect(Object.keys(back)).toEqual(['/c'])
    expect(back['/c']?.todos).toEqual(['one'])
    expect(back['/c']?.effects).toEqual([{ label: 'l', undo: '' }])
  })

  test('the brief and the summary name what is left', () => {
    const snap = earlier()
    const brief = briefOf(snap, 10 * HOUR)
    expect(brief.startsWith('前回のセッション（3 時間前、4 ターン）の続きです。')).toBe(true)
    expect(brief).toContain('- add a regression test for the parser')
    expect(brief).toContain('- git push origin main（取り消し: git push --force-with-lease origin <prev>:main）')
    expect(brief).toContain('- pnpm test @ .')
    expect(brief).toContain('検証されていない編集が残ったまま終わりました。')
    expect(summaryOf(snap)).toBe('「パーサのエラー位置を直して」 · TODO 1 · 未確認の外部操作 1 · 赤いチェック 1 · 未検証の編集あり')
    expect(briefOf(earlier({ todos: [], effects: [], red: [], isUnverified: false }), 10 * HOUR)).not.toContain('TODO')
    expect([agoOf(10_000), agoOf(5 * 60_000), agoOf(3 * HOUR), agoOf(50 * HOUR)]).toEqual(['たった今', '5 分前', '3 時間前', '2 日前'])
  })
})

describe('in a session', () => {
  test('a turn saves what the session leaves, and the next session there is offered it', async ($, on) => {
    const store: Record<string, unknown> = {}
    world(on, { todos: [TODO], ledger: [PUSH], isFlagged: true }, store, { sessionId: 'session-1' })
    await $.session.start(START)
    expect(await run($)).toContain('前回のセッションの記録がありません')
    await type($, 'パーサのエラー位置を直して')
    await endTurn($)
    const kept = fromStore(store.snapshots)[ROOT]
    expect(kept?.ask).toBe('パーサのエラー位置を直して')
    expect(kept?.turns).toBe(1)
    expect(kept?.todos).toEqual([TODO.text])
  })

  test('a session where nobody typed leaves the last record as it was', async ($, on) => {
    const store: Record<string, unknown> = { snapshots: { [ROOT]: earlier() } }
    world(on, {}, store)
    await $.session.start(START)
    await endTurn($)
    await $.session.end({ reason: 'other', sessionId: 'session-2', resume: { id: 'session-2' } } as never)
    expect(fromStore(store.snapshots)[ROOT]?.sessionId).toBe('session-1')
  })

  test('a resumed session is not offered its own record', async ($, on) => {
    world(on, {}, { snapshots: { [ROOT]: earlier({ sessionId: 'session-2' }) } })
    await $.session.start(START)
    expect(await run($)).toContain('記録がありません')
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    test(`the ${surface} band puts the brief into the prompt and goes`, async ($, on) => {
      const w = world(on, {}, { snapshots: { [ROOT]: earlier() } })
      await $.session.start(START)
      const ui = await $.ui.mount({ plugin: 'handoff', surface, ...BAND })
      expect(await ui.find({ type: 'Text', text: /前回の続き（3 時間前）: 「パーサのエラー位置を直して」 · TODO 1/ })).toBeDefined()
      await ui.press({ key: 'carry' })
      expect(w.filled[0]?.startsWith('前回のセッション（3 時間前、4 ターン）の続きです。')).toBe(true)
      expect(await ui.find({ type: 'Text', text: /前回の続き/ })).toBeUndefined()
      await ui.unmount()
    })
  }

  test('sending the brief keeps the last ask as the one this session leaves', async ($, on) => {
    const store: Record<string, unknown> = { snapshots: { [ROOT]: earlier() } }
    world(on, {}, store)
    await $.session.start(START)
    const ui = await $.ui.mount({ plugin: 'handoff', surface: 'terminal', ...BAND })
    await ui.press({ key: 'carry' })
    await ui.unmount()
    await type($, briefOf(earlier(), 10 * HOUR))
    await endTurn($)
    const kept = fromStore(store.snapshots)[ROOT]
    expect(kept?.sessionId).toBe('session-2')
    expect(kept?.ask).toBe('パーサのエラー位置を直して')
  })

  test('typing something else takes the band down; 閉じる does too', async ($, on) => {
    world(on, {}, { snapshots: { [ROOT]: earlier() } })
    await $.session.start(START)
    const ui = await $.ui.mount({ plugin: 'handoff', surface: 'terminal', ...BAND })
    expect(await ui.find({ type: 'Text', text: /前回の続き/ })).toBeDefined()
    await type($, '別の作業をする')
    expect(await ui.find({ type: 'Text', text: /前回の続き/ })).toBeUndefined()
    await ui.unmount()
    expect(await run($)).toContain('前回の最後の依頼: 「パーサのエラー位置を直して」')
  })

  test('clear forgets this repository\'s record', async ($, on) => {
    const store: Record<string, unknown> = { snapshots: { [ROOT]: earlier(), '/other': earlier({ root: '/other' }) } }
    world(on, {}, store)
    await $.session.start(START)
    expect(await run($, 'clear')).toContain('消しました')
    expect(Object.keys(fromStore(store.snapshots))).toEqual(['/other'])
    expect(await run($)).toContain('記録がありません')
  })

  test('a prompt that cannot take the brief leaves the band up and says so', async ($, on) => {
    const w = world(on, {}, { snapshots: { [ROOT]: earlier() } })
    w.isFillRefused = true
    await $.session.start(START)
    const ui = await $.ui.mount({ plugin: 'handoff', surface: 'terminal', ...BAND })
    await ui.press({ key: 'carry' })
    expect(await ui.find({ type: 'Text', text: /前回の続き/ })).toBeDefined()
    expect(w.toasts[0]).toContain('/handoff で全文を表示できます')
    await ui.unmount()
  })

  test('another repository written by another session in between is kept', async ($, on) => {
    const store: Record<string, unknown> = {}
    const w = world(on, {}, store, { sessionId: 'session-1' })
    // Another session, having read before this write, writes its own repository over it once.
    w.race = () => ({ '/other': earlier({ root: '/other', sessionId: 'session-9' }) })
    await $.session.start(START)
    await type($, 'go')
    await endTurn($)
    expect(Object.keys(fromStore(store.snapshots)).sort()).toEqual(['/other', ROOT])
  })

  test('off, nothing is offered or kept',{ options: { enabled: false } }, async ($, on) => {
    const store: Record<string, unknown> = { snapshots: { [ROOT]: earlier() } }
    world(on, {}, store)
    await $.session.start(START)
    const ui = await $.ui.mount({ plugin: 'handoff', surface: 'terminal', ...BAND })
    expect(await ui.find({ type: 'Text', text: /前回の続き/ })).toBeUndefined()
    await ui.unmount()
    await type($, 'go')
    await endTurn($)
    expect(fromStore(store.snapshots)[ROOT]?.sessionId).toBe('session-1')
  })
})
