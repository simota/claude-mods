import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { HandoffSnapshot } from '../types'
import { agoOf, briefOf, clipAsk, forget, fromStore, keep, snapshotOf, summaryOf } from './brief'

const STORE_KEY = 'snapshots'
// The brief's first words: a prompt sent from it is not this session's own ask.
const BRIEF_HEAD = '前回のセッション（'

const previous = atom({ plugin: 'handoff', key: 'previous' } as const, null as HandoffSnapshot | null)
const isHidden = atom({ plugin: 'handoff', key: 'isHidden' } as const, false)
const ask = atom({ plugin: 'handoff', key: 'ask' } as const, null as string | null)
const turns = atom({ plugin: 'handoff', key: 'turns' } as const, 0)

// The other mods' values, read only: their owners alone write them.
const todoOpen = { plugin: 'todo-agent', key: 'open' } as const
const ledger = { plugin: 'side-effect-ledger', key: 'entries' } as const
const flagged = { plugin: 'done-gate', key: 'isFlagged' } as const
const checks = { plugin: 'kachi', key: 'checks' } as const

async function rootOf($: EngineInterface): Promise<string> {
  return (await $.session.repo())?.root ?? (await $.session.cwd())
}

// $.store has no versioned write: this module's writes run one after another, each on the
// snapshots as stored. When another session wrote over them in between, the change is made
// again on theirs and written once more, as hit-rate does.
let queue: Promise<unknown> = Promise.resolve()

function mutate($: EngineInterface, change: (all: Record<string, HandoffSnapshot>) => Record<string, HandoffSnapshot>): Promise<void> {
  const run = queue.then(async () => {
    const wrote = change(fromStore(await $.store.get(STORE_KEY)))
    await $.store.set(STORE_KEY, wrote)
    const stored = fromStore(await $.store.get(STORE_KEY))
    if (JSON.stringify(stored) !== JSON.stringify(wrote)) await $.store.set(STORE_KEY, change(stored))
  })
  queue = run.catch(() => undefined)
  return run
}

/** Keeps what this session leaves for the next one here; nothing until the person has typed a prompt. */
async function save($: EngineInterface): Promise<void> {
  const last = await read($, ask)
  if (last === null) return
  const [sessionId, root, at, todos, entries, isFlagged, held, count] = await Promise.all([
    $.session.id(),
    rootOf($),
    $.clock.now(),
    $.state.get(todoOpen),
    $.state.get(ledger),
    $.state.get(flagged),
    $.state.get(checks),
    read($, turns),
  ])
  const snap = snapshotOf(
    { sessionId, root, at, ask: last, turns: count },
    { todos: todos.value, ledger: entries.value, isFlagged: isFlagged.value, checks: held.value },
  )
  await mutate($, all => keep(all, snap))
}

async function carryOn($: EngineInterface, snap: HandoffSnapshot): Promise<void> {
  const filled = await $.prompt.fill({ text: briefOf(snap, await $.clock.now()), mode: 'insert' })
  if (!filled.isFilled) {
    // A dialog holds the prompt, or there is none: the band stays for another press.
    $.ui.toast('プロンプト欄に入れられませんでした。/handoff で全文を表示できます。')
    return
  }
  await update($, isHidden, () => true)
  // Sending the brief continues the last ask: it stays the ask this session leaves.
  await update($, ask, was => was ?? snap.ask)
}

export const register: Register = (on, options) => {
  const isEnabled = options.enabled !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'handoff',
      description: 'このリポジトリで前回のセッションが残したもの（最後の依頼・TODO・未確認の外部操作・赤いチェック）を表示（clear で消す）',
      argumentHint: '[clear]',
    })
    if (isEnabled) {
      const [all, root, sessionId] = await Promise.all([$.store.get(STORE_KEY).then(fromStore), rootOf($), $.session.id()])
      const snap = all[root]
      // A resumed session finds its own snapshot: nothing to hand over.
      await update($, previous, () => (snap === undefined || snap.sessionId === sessionId ? null : snap))
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (isEnabled && e.origin.kind === 'composer' && e.command === undefined && !e.isMeta && e.text.trim() !== '') {
      if (!e.text.startsWith(BRIEF_HEAD)) await update($, ask, () => clipAsk(e.text))
      // The person has moved on: the band goes, the record stays for /handoff.
      await update($, isHidden, () => true)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!isEnabled || e.agentId !== undefined) return done
    try {
      await update($, turns, n => n + 1)
      await save($)
    } catch (err) {
      $.ui.log(`handoff: ${String(err)}`, { to: 'debug' })
    }
    return done
  })

  on('session.end', async ($, e, next) => {
    if (isEnabled) await save($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isEnabled || e.props.hasSurvey) return next(e)
    const snap = await read($, previous)
    if (snap === null || (await read($, isHidden))) return next(e)
    const now = await $.clock.now()
    const { Box, Button, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Box>
          <Text color="cyan" wrap="truncate-end">
            前回の続き（{agoOf(now - snap.at)}）: {summaryOf(snap)}{' '}
          </Text>
          <Button key="carry" label="続きを入れる" variant="primary" onPress={() => carryOn($, snap)} />
          <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, isHidden, () => true)} />
        </Box>
        {below}
      </Box>
    )
  })

  on('command.run', { command: 'handoff' }, async ($, e) => {
    if (!isEnabled) return { text: 'handoff: 無効（/plugin configure handoff で有効化）' }
    const root = await rootOf($)
    if (e.args.trim() === 'clear') {
      await mutate($, all => forget(all, root))
      await update($, previous, () => null)
      return { text: `${root} の前回の記録を消しました。` }
    }
    const snap = await read($, previous)
    if (snap === null) return { text: `${root} には前回のセッションの記録がありません。` }
    return { text: briefOf(snap, await $.clock.now()) }
  })
}
