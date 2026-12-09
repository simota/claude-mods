import type { On, SessionAppendInput } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import type { TodoItem } from '../types'
import {
  addTodos,
  ASK_MAX_ITEMS,
  askFor,
  extractTodos,
  fromStore,
  markDone,
  MAX_ITEMS,
  MAX_STORE_CHARS,
  MAX_TEXT,
  RECENT_DONE,
  recentDoneFor,
  reopen,
  reopenable,
  STORED_TEXT_NOTE,
  unclosedSpan,
} from '../hooks/todos'

const PROJECT = '/repo/app'
const SURFACES = ['terminal', 'desktop'] as const

function world(on: On, entries: Record<string, unknown> = {}, { store = true } = {}): void {
  if (store) mock.store(on, entries)
  mock.clock(on, { now: 1_000 })
  on('session.repo', () => ({ value: { root: PROJECT, remote: null, internal: false, name: null } }))
  on('session.cwd', () => ({ value: `${PROJECT}/src` }))
  on('session.id', () => ({ value: 'session-1' }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))
  toasts.length = 0
  on('ui.toast', ($, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
}

const toasts: string[] = []

/**
 * A store that keeps a version per key, as the engine's does: a conditional write on a
 * version another writer has moved past is refused. `beforeWrite` lands another session's
 * write right before this module's next one.
 */
function versioned(on: On, initial: Record<string, unknown>) {
  const values: Record<string, unknown> = { ...initial }
  const versions = new Map(Object.keys(initial).map(key => [key, 1]))
  const control = {
    beforeWrite: undefined as ((value: unknown) => unknown) | undefined,
    failWrites: false,
    conflicts: 0,
    writes: 0,
    value: (key: string) => values[key],
  }
  on('store.get', ($, e) => ({ value: values[e.key], ...(e.isVersioned ? { version: versions.get(e.key) ?? 0 } : {}) }))
  on('store.set', ($, e) => {
    if (control.failWrites) return { deny: 'store write temporarily unavailable' }
    if (control.beforeWrite !== undefined) {
      values[e.key] = control.beforeWrite(values[e.key])
      versions.set(e.key, (versions.get(e.key) ?? 0) + 1)
      control.beforeWrite = undefined
    }
    if (e.ifVersion !== undefined && e.ifVersion !== (versions.get(e.key) ?? 0)) {
      control.conflicts += 1
      return { value: { isSet: false, version: versions.get(e.key) ?? 0 } }
    }
    control.writes += 1
    values[e.key] = e.value
    const version = (versions.get(e.key) ?? 0) + 1
    versions.set(e.key, version)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version } }
  })
  return control
}

function pane($: Engine, surface: (typeof SURFACES)[number]) {
  return $.ui.mount({
    plugin: 'todo-agent',
    surface,
    component: 'Pane',
    requestId: 'todo-agent',
    props: {
      title: 'TODO(agent)',
      isFocused: true,
      bodyColumns: 80,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  })
}

function reply(uuid: string, text: string): SessionAppendInput {
  return {
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text }] },
    door: 'response',
    origin: { kind: 'model', model: 'test-model' },
    uuid,
  }
}

function todos($: Engine, args: string) {
  return $.command.run({
    command: 'todos',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })
}

function item(id: string, isDone: boolean, createdAt: number): TodoItem {
  return { id, text: id, project: PROJECT, sessionId: 's', createdAt, isDone }
}

describe('extractTodos', () => {
  test('finds each marker line and skips the placeholder', () => {
    const text = [
      'Done.',
      '#TODO(agent): add a regression test for the parser',
      '- `#TODO(agent): <action>`',
      '  #TODO(agent): wire the retry flag`',
    ].join('\n')
    expect(extractTodos(text)).toEqual(['add a regression test for the parser', 'wire the retry flag'])
  })

  test('ignores mentions of the format inside a sentence, table cell or inline code', () => {
    const text = [
      '| **todo-agent** | Claude の返答に出てきた `#TODO(agent): …` を記録 | `/todos` |',
      'Mark follow-ups as `#TODO(agent): <action>` in reports.',
      'See #TODO(agent): not a line start',
      '> - #TODO(agent): quoted bullet counts',
      '1. #TODO(agent): numbered counts',
      '#TODO(agent): …',
    ].join('\n')
    expect(extractTodos(text)).toEqual(['quoted bullet counts', 'numbered counts'])
  })

  test('keeps balanced backticks, strips an unbalanced closing one, and skips the quoted placeholder', () => {
    const text = [
      '#TODO(agent): rename `foo` to `bar`',
      '#TODO(agent): `<action>`',
      '#TODO(agent): wire `retry`',
      '#TODO(agent): drop the flag`',
    ].join('\n')
    expect(extractTodos(text)).toEqual(['rename `foo` to `bar`', 'wire `retry`', 'drop the flag'])
  })

  test(`cuts a long action to ${MAX_TEXT} characters`, () => {
    const [action = ''] = extractTodos(`#TODO(agent): ${'x'.repeat(1000)}`)
    expect(action.length).toBe(MAX_TEXT)
    expect(action.endsWith('…')).toBe(true)
  })

  test('a cut that would split a code span drops the span instead', () => {
    // 290 x, a space, then a 52-character span: the cut at 299 lands inside it.
    const [action = ''] = extractTodos(`#TODO(agent): ${'x'.repeat(290)} \`${'y'.repeat(50)}\``)
    expect(action).toBe(`${'x'.repeat(290)}…`)
  })

  test('a double-backtick span holding a single backtick is kept whole', () => {
    expect(extractTodos('#TODO(agent): use ``code with ` tick``')).toEqual(['use ``code with ` tick``'])
    expect(unclosedSpan('use ``code with ` tick``')).toBe(-1)
    expect(unclosedSpan('drop the flag`')).toBe(13)
  })

  test('skips marker lines inside fenced code blocks', () => {
    const text = [
      '#TODO(agent): before the fence',
      '```markdown',
      '#TODO(agent): an example in a fence',
      '```',
      '~~~~',
      '#TODO(agent): in a tilde fence',
      '```',
      '#TODO(agent): still inside, a backtick line does not close tildes',
      '~~~~',
      '#TODO(agent): after the fences',
    ].join('\n')
    expect(extractTodos(text)).toEqual(['before the fence', 'after the fences'])
  })

  test('完了 stamps the time, 戻す undoes it, and neither touches another item', () => {
    const items = [item('a', false, 1), item('b', false, 2)]
    const done = markDone(items, 'a', 50)
    expect(done.find(one => one.id === 'a')).toEqual({ ...item('a', true, 1), doneAt: 50 })
    expect(done.find(one => one.id === 'b')).toEqual(item('b', false, 2))
    expect(reopen(done, 'a')).toEqual(items)
  })

  test('nothing to change answers the same list, so no write follows', () => {
    const items = [item('a', true, 1), item('b', false, 2)]
    expect(markDone(items, 'a', 9)).toBe(items)
    expect(markDone(items, 'gone', 9)).toBe(items)
    expect(reopen(items, 'b')).toBe(items)
    expect(reopenable(items, 'gone')).toBe('missing')
    expect(addTodos(items, [item('b', false, 3)])).toBe(items)
  })

  test('a reply stored twice (same id) is not added twice, even after its item was done', () => {
    const items = [item('u1:0', true, 1)]
    expect(addTodos(items, [{ ...item('u1:0', false, 1) }])).toBe(items)
  })

  test('戻す is refused when the same text is open again in the project', () => {
    const items = [{ ...item('old', true, 1), text: 'bump deps', doneAt: 5 }, { ...item('new', false, 6), text: 'bump deps' }]
    expect(reopenable(items, 'old')).toBe('duplicate')
    expect(reopen(items, 'old')).toBe(items)
  })

  test(`recent done lists this project's last ${RECENT_DONE} done through the pane, newest first`, () => {
    const items = [
      ...Array.from({ length: RECENT_DONE + 2 }, (_, i) => ({ ...item(`d${i}`, true, i), doneAt: 100 + i })),
      item('legacy-done', true, 50),
      { ...item('elsewhere', true, 1), project: '/p/other', doneAt: 999 },
      item('open', false, 1),
    ]
    expect(recentDoneFor(items, PROJECT).map(one => one.id)).toEqual(['d6', 'd5', 'd4', 'd3', 'd2'])
  })

  test('items stored before 0.2.0 still load; a malformed doneAt is dropped, the item kept', () => {
    const legacy = { id: 'x', text: 't', project: PROJECT, sessionId: 's', createdAt: 1, isDone: true }
    const loaded = fromStore([legacy, { ...legacy, id: 'y', doneAt: 'soon' }, { ...legacy, id: 'z', isDone: false, doneAt: 4 }, { id: 3 }])
    expect(loaded).toEqual([legacy, { ...legacy, id: 'y' }, { ...legacy, id: 'z', isDone: false }])
  })

  test('the ask names each item and has Claude check the current state first', () => {
    expect(askFor([{ ...item('a', false, 1), text: 'rotate the API key' }])).toBe(
      '次の TODO(agent) に取り組んでください。着手する前に現状を確かめ、すでに済んでいるものや不要になったものはそう伝えてください。\n- rotate the API key\n',
    )
    const many = Array.from({ length: ASK_MAX_ITEMS + 3 }, (_, i) => item(`t${i}`, false, i))
    const lines = askFor(many).trimEnd().split('\n')
    expect(lines[0]).toStartWith(`次の TODO(agent) ${ASK_MAX_ITEMS + 3} 件に取り組んでください。`)
    expect(lines.filter(line => line.startsWith('- ')).length).toBe(ASK_MAX_ITEMS)
    expect(lines.at(-1)).toBe('（ほか 3 件は /todos で確認できます）')
  })

  test('a done item does not block the same TODO coming back', () => {
    const done = { ...item('old', true, 1), text: 'bump deps' }
    const again = { ...item('new', false, 2), text: 'bump deps' }
    expect(addTodos([done], [again]).map(one => one.id)).toEqual(['old', 'new'])
    const stillOpen = { ...done, isDone: false }
    expect(addTodos([stillOpen], [again]).map(one => one.id)).toEqual(['old'])
  })

  test('keeps the store under its size bound, newest first', () => {
    // 400 items of 3,000 characters is about 1.2M characters, past the 1M bound.
    const items = Array.from({ length: 400 }, (_, i) => ({ ...item(`big-${i}`, false, i), text: `${i} ${'y'.repeat(3000)}` }))
    const kept = addTodos([], items)
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(MAX_STORE_CHARS)
    expect(kept.length).toBeLessThan(400)
    expect(kept.some(one => one.id === 'big-399')).toBe(true)
    expect(kept.some(one => one.id === 'big-0')).toBe(false)
  })

  test('drops done items first past the cap', () => {
    const items = Array.from({ length: MAX_ITEMS }, (_, i) => item(`open-${i}`, i === 0, i))
    const trimmed = addTodos(items, [item('new', false, MAX_ITEMS)])
    expect(trimmed.length).toBe(MAX_ITEMS)
    expect(trimmed.some(one => one.id === 'open-0')).toBe(false)
    expect(trimmed.some(one => one.id === 'new')).toBe(true)
  })
})

describe('todo-agent', () => {
  test('records markers from replies once per project and text', async ($, on) => {
    world(on)
    await $.session.append(reply('u1', '#TODO(agent): rotate the API key\n#TODO(agent): rotate the API key'))
    await $.session.append(reply('u2', 'again\n#TODO(agent): rotate the API key\n#TODO(agent): bump deps'))

    const ran = await todos($, 'all')
    expect(ran.text).toBe(`${STORED_TEXT_NOTE}\n\n${PROJECT} (2)\n  - rotate the API key\n  - bump deps`)
  })

  test("skips a subagent's reply", async ($, on) => {
    world(on)
    await $.session.append({ ...reply('u1', '#TODO(agent): from the subagent'), agentId: 'agent-1' })
    expect((await todos($, 'all')).text).toBe('未完了の TODO(agent) はありません。')
  })

  test('replies appended at once never undo each other', async ($, on) => {
    world(on, { items: [item('first', false, 1)] })
    await Promise.all([
      $.session.append(reply('u1', '#TODO(agent): one')),
      $.session.append(reply('u2', '#TODO(agent): two')),
      $.session.append(reply('u3', '#TODO(agent): three')),
    ])
    const lines = ((await todos($, 'all')).text ?? '').split('\n')
    expect(lines).toContain(`${PROJECT} (4)`)
    for (const text of ['one', 'two', 'three', 'first']) expect(lines).toContain(`  - ${text}`)
  })

  test("another session's write between the read and the write is kept, and so is ours", async ($, on) => {
    world(on, {}, { store: false })
    const store = versioned(on, { items: [] })
    // Right before this module's first write, another session lands its own item.
    store.beforeWrite = () => [{ ...item('theirs', false, 5), text: 'from the other session' }]
    await $.session.append(reply('u1', '#TODO(agent): mine'))

    expect(store.conflicts).toBe(1)
    expect((store.value('items') as TodoItem[]).map(one => one.text).sort()).toEqual(['from the other session', 'mine'])
  })

  test('戻す while another session marks a different item done keeps both changes', async ($, on) => {
    world(on, {}, { store: false })
    const store = versioned(on, { items: [{ ...item('a', true, 1), doneAt: 10 }, item('b', false, 2)] })
    await $.session.start({ cwd: PROJECT, sessionId: 'session-1' } as never)
    const ui = await pane($, 'terminal')
    store.beforeWrite = value => markDone(fromStore(value), 'b', 20)
    await ui.press({ key: 'reopen:a' })

    const stored = store.value('items') as TodoItem[]
    expect(stored.map(one => [one.id, one.isDone])).toEqual([['a', false], ['b', true]])
    await ui.unmount()
  })

  test('a save that keeps failing is told in a toast and the item stays open', async ($, on) => {
    world(on, {}, { store: false })
    const store = versioned(on, { items: [item('a', false, 1)] })
    await $.session.start({ cwd: PROJECT, sessionId: 'session-1' } as never)
    const ui = await pane($, 'desktop')
    store.failWrites = true
    await ui.press({ key: 'done:a' })

    expect(toasts.at(-1)).toBe('TODO(agent) を保存できませんでした（完了）。もう一度押してください。')
    expect(await ui.find({ type: 'Button', key: 'done:a' })).toBeDefined()
    expect((store.value('items') as TodoItem[])[0]?.isDone).toBe(false)
    store.failWrites = false
    await ui.press({ key: 'done:a' })
    expect((store.value('items') as TodoItem[])[0]?.isDone).toBe(true)
    await ui.unmount()
  })

  test('the same reply stored twice writes once', async ($, on) => {
    world(on, {}, { store: false })
    const store = versioned(on, { items: [] })
    await $.session.append(reply('u1', '#TODO(agent): once'))
    await $.session.append(reply('u1', '#TODO(agent): once'))
    expect(store.writes).toBe(1)
  })

  test('leaves the row as it came', async ($, on) => {
    world(on)
    const session = mock.session(on)
    await $.session.append(reply('u1', '#TODO(agent): keep me'))
    expect(session.appended()[0]?.message.content).toEqual([{ type: 'text', text: '#TODO(agent): keep me' }])
  })

  test('/todos all lists every project', async ($, on) => {
    world(on, {
      items: [
        { ...item('a', false, 1), text: 'first', project: '/p/one' },
        { ...item('b', true, 2), text: 'finished', project: '/p/one' },
        { ...item('c', false, 3), text: 'second', project: '/p/two' },
      ],
    })
    const ran = await todos($, 'all')
    expect(ran.text).toBe(`${STORED_TEXT_NOTE}\n\n/p/one (1)\n  - first\n\n/p/two (1)\n  - second`)
  })

  for (const surface of SURFACES) {
    test(`the ${surface} pane: 完了 moves an item to 最近完了, 戻す brings it back, both kept in the store`, async ($, on) => {
      world(on, { items: [item('older', false, 1), item('newer', false, 2)] })
      const opened = await todos($, '')
      expect(opened.text).toBe('TODO(agent) ペインを開きました（2 件）。')

      const ui = await pane($, surface)
      expect(await ui.find({ type: 'Text', text: /newer/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '最近完了' })).toBeUndefined()
      await ui.press({ key: 'done:newer' })

      expect(await ui.find({ type: 'Button', key: 'done:newer' })).toBeUndefined()
      expect(await ui.find({ type: 'Button', key: 'reopen:newer' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: '最近完了' })).toBeDefined()
      expect((await todos($, 'all')).text).toBe(`${STORED_TEXT_NOTE}\n\n${PROJECT} (1)\n  - older`)

      // A later session reading the store still offers 戻す.
      await $.session.start({ cwd: PROJECT, sessionId: 'session-2' } as never)
      expect(await ui.find({ type: 'Button', key: 'reopen:newer' })).toBeDefined()

      await ui.press({ key: 'reopen:newer' })
      expect(await ui.find({ type: 'Button', key: 'done:newer' })).toBeDefined()
      expect(await ui.find({ type: 'Button', key: 'reopen:newer' })).toBeUndefined()
      expect((await todos($, 'all')).text).toBe(`${STORED_TEXT_NOTE}\n\n${PROJECT} (2)\n  - newer\n  - older`)
      await ui.unmount()
    })

    test(`the ${surface} pane puts one item, or all of them, into the prompt`, async ($, on) => {
      world(on, { items: [{ ...item('a', false, 1), text: 'bump deps' }, { ...item('b', false, 2), text: 'rotate the key' }] })
      const filled: { text: string; mode?: string }[] = []
      on('prompt.fill', ($, e) => {
        filled.push({ text: e.text, mode: e.mode })
        return { isFilled: true } as never
      })
      await todos($, '')
      const ui = await pane($, surface)
      await ui.press({ key: 'ask:a' })
      await ui.press({ key: 'ask:all' })

      expect(filled.map(one => one.mode)).toEqual(['insert', 'insert'])
      expect(filled[0]?.text).toEndWith('\n- bump deps\n')
      expect(filled[1]?.text).toStartWith('次の TODO(agent) 2 件に取り組んでください。')
      expect(filled[1]?.text).toEndWith('\n- rotate the key\n- bump deps\n')
      // Asking is not finishing: both stay open.
      expect((await todos($, 'all')).text).toBe(`${STORED_TEXT_NOTE}\n\n${PROJECT} (2)\n  - rotate the key\n  - bump deps`)
      await ui.unmount()
    })
  }

  test('a prompt that cannot take the ask says so and changes nothing', async ($, on) => {
    world(on, { items: [item('a', false, 1)] })
    on('prompt.fill', () => ({ isFilled: false, refusal: 'dialog' }) as never)
    await todos($, '')
    const ui = await pane($, 'terminal')
    expect(await ui.find({ type: 'Button', key: 'ask:all' })).toBeUndefined()
    await ui.press({ key: 'ask:a' })
    expect(toasts).toEqual(['プロンプト欄に入れられませんでした。/todos all で一覧を表示できます。'])
    expect(await ui.find({ type: 'Button', key: 'done:a' })).toBeDefined()
    await ui.unmount()
  })

  test('戻す does not open a second copy of a TODO that came back in a later reply', async ($, on) => {
    world(on, { items: [{ ...item('old', true, 1), text: 'bump deps', doneAt: 5 }] })
    await todos($, '')
    await $.session.append(reply('u9', '#TODO(agent): bump deps'))
    const ui = await pane($, 'desktop')
    await ui.press({ key: 'reopen:old' })

    expect(toasts).toEqual(['同じ TODO(agent) が未完了にあるため、戻しませんでした。'])
    expect((await todos($, 'all')).text).toBe(`${STORED_TEXT_NOTE}\n\n${PROJECT} (1)\n  - bump deps`)
    await ui.unmount()
  })
})
