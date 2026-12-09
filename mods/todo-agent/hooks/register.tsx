import type { EngineInterface, Register } from 'claude-code'

import type { TodoItem } from '../types'
import { updateStored } from './store'
import { addTodos, askFor, extractTodos, formatAll, fromStore, markDone, openFor, recentDoneFor, reopen, reopenable } from './todos'
import type { Reopened } from './todos'

const PANE = 'todo-agent'
const STORE_KEY = 'items'
const open = { plugin: 'todo-agent', key: 'open' } as const
const recentDone = { plugin: 'todo-agent', key: 'recentDone' } as const

async function loadItems($: EngineInterface): Promise<TodoItem[]> {
  return fromStore(await $.store.get(STORE_KEY))
}

async function currentProject($: EngineInterface): Promise<string> {
  return (await $.session.repo())?.root ?? (await $.session.cwd())
}

// Mirrors the current project's open and recently done items into $.state and the status
// line; answers how many are open.
async function refresh($: EngineInterface, items: readonly TodoItem[]): Promise<number> {
  const project = await currentProject($)
  const list = openFor(items, project)
  await $.state.set(open, list)
  await $.state.set(recentDone, recentDoneFor(items, project))
  $.ui.status(list.length > 0 ? `TODO(agent): ${list.length}` : undefined)
  return list.length
}

// Every change is a conditional write on the version it read: a write another session
// landed in between makes the change run again on what that session stored, so a reply,
// a 完了 and a 戻す never undo each other within or across sessions. This module's own
// changes also run one after another, so each reads the one before it.
let queue: Promise<unknown> = Promise.resolve()

function mutate($: EngineInterface, change: (items: TodoItem[]) => TodoItem[]): Promise<TodoItem[]> {
  const run = queue.then(async () => {
    const items = await updateStored($, STORE_KEY, fromStore, change)
    await refresh($, items)
    return items
  })
  queue = run.catch(() => undefined)
  return run
}

/** Runs a pane press; a failed save is said in a toast and logged, never shown as done. */
async function pressed($: EngineInterface, what: string, act: () => Promise<void>): Promise<void> {
  try {
    await act()
  } catch (err) {
    $.ui.log(`todo-agent: ${what}: ${String(err)}`, { to: 'debug' })
    $.ui.toast(`TODO(agent) を保存できませんでした（${what}）。もう一度押してください。`)
  }
}

async function ask($: EngineInterface, list: readonly TodoItem[]): Promise<void> {
  if (list.length === 0) return
  const filled = await $.prompt.fill({ text: askFor(list), mode: 'insert' })
  // A dialog holds the prompt, or there is none: nothing changed, the button stays.
  if (!filled.isFilled) $.ui.toast('プロンプト欄に入れられませんでした。/todos all で一覧を表示できます。')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'todos',
      description: 'TODO(agent) の一覧をペインで開く（all で全プロジェクトを表示）',
      argumentHint: '[all]',
    })
    await refresh($, await loadItems($))

    return next(e)
  })

  on('session.append', { door: 'response' }, async ($, e, next) => {
    const stored = await next(e)
    // A subagent's reply is read by the agent that spawned it, never shown to the person.
    if (e.agentId !== undefined || e.message.type !== 'assistant') return stored

    const texts = e.message.content.flatMap(block =>
      block.type === 'text' && typeof block.text === 'string' ? extractTodos(block.text) : [],
    )
    if (texts.length === 0) return stored

    const [project, sessionId, createdAt] = await Promise.all([
      currentProject($),
      $.session.id(),
      $.clock.now(),
    ])
    const added = texts.map((text, i) => ({
      id: `${e.uuid}:${i}`,
      text,
      project,
      sessionId,
      createdAt,
      isDone: false,
    }))
    try {
      await mutate($, items => addTodos(items, added))
    } catch (err) {
      $.ui.log(`todo-agent: ${String(err)}`, { to: 'debug' })
    }

    return stored
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'todos' }, async ($, e) => {
    const items = await loadItems($)
    if (e.args.trim() === 'all') return { text: formatAll(items) }

    const count = await refresh($, items)
    await $.ui.open({ id: PANE, title: 'TODO(agent)' })

    return { text: `TODO(agent) ペインを開きました（${count} 件）。` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const [{ value: list = [] }, { value: done = [] }] = await Promise.all([$.state.get(open), $.state.get(recentDone)])

    return (
      <Box flexDirection="column">
        {list.length === 0 && <Text dimColor>未完了の TODO(agent) はありません。</Text>}
        {list.length > 1 && (
          <Box flexDirection="row">
            <Button key="ask:all" label={`すべて頼む（${list.length}）`} onPress={() => ask($, list)} />
          </Box>
        )}
        {list.map(item => (
          <Box key={item.id} flexDirection="row">
            <Button
              key={`done:${item.id}`}
              label="完了"
              onPress={() =>
                pressed($, '完了', async () => {
                  const at = await $.clock.now()
                  await mutate($, items => markDone(items, item.id, at))
                })
              }
            />
            <Button key={`ask:${item.id}`} label="Claude に頼む" onPress={() => ask($, [item])} />
            <Text> {item.text}</Text>
          </Box>
        ))}
        {done.length > 0 && <Text dimColor>最近完了</Text>}
        {done.map(item => (
          <Box key={`recent:${item.id}`} flexDirection="row">
            <Button
              key={`reopen:${item.id}`}
              label="戻す"
              onPress={() =>
                pressed($, '戻す', async () => {
                  // Set by the last run of the change: a conflict can run it again on newer items.
                  const seen: { outcome: Reopened } = { outcome: 'missing' }
                  await mutate($, items => {
                    seen.outcome = reopenable(items, item.id)
                    return reopen(items, item.id)
                  })
                  if (seen.outcome === 'duplicate') $.ui.toast('同じ TODO(agent) が未完了にあるため、戻しませんでした。')
                })
              }
            />
            <Text dimColor> {item.text}</Text>
          </Box>
        ))}
      </Box>
    )
  })
}
