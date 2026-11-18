import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { RuleBook, RuleSeen } from '../types'
import { addHits, candidatesOf, dismiss, emptyBook, fromStore, isPromotable, isSame, labelOf, observe, promote, reportLines, sectionText } from './rules'

const STORE_KEY = 'book'
const SECTION_ID = 'rule-promote:rules'

const book = atom({ plugin: 'rule-promote', key: 'book' } as const, emptyBook() as RuleBook)
const seen = atom({ plugin: 'rule-promote', key: 'seen' } as const, { auditTurn: null, isFlagged: false, guardIds: [] } as RuleSeen)
const section = atom({ plugin: 'rule-promote', key: 'section' } as const, null as string | null)
const snoozed = atom({ plugin: 'rule-promote', key: 'snoozed' } as const, [] as string[])

// The detectors' values, read only: their owners alone write them.
const auditLatest = { plugin: 'self-audit', key: 'latest' } as const
const auditViolations = { plugin: 'self-audit', key: 'violations' } as const
const flagged = { plugin: 'done-gate', key: 'isFlagged' } as const
const guardEntries = { plugin: 'assertion-guard', key: 'entries' } as const
// Rules hit-rate found mostly wrong: never offered. Empty while hit-rate is off or not installed.
const muted = { plugin: 'hit-rate', key: 'muted' } as const

// $.store has no versioned write: this module's writes run one after another, each on the book
// as stored. When another session wrote over it in between, the change is made again on theirs
// and written once more, as hit-rate does.
let queue: Promise<unknown> = Promise.resolve()

function mutate($: EngineInterface, change: (was: RuleBook) => RuleBook): Promise<RuleBook> {
  const run = queue.then(async () => {
    const wrote = change(fromStore(await $.store.get(STORE_KEY)))
    await $.store.set(STORE_KEY, wrote)
    let stored = fromStore(await $.store.get(STORE_KEY))
    if (!isSame(stored, wrote)) {
      stored = change(stored)
      await $.store.set(STORE_KEY, stored)
    }
    await update($, book, () => stored)
    return stored
  })
  queue = run.catch(() => undefined)
  return run
}

/** Counts what the detectors flagged since the last sweep. */
async function sweep($: EngineInterface): Promise<void> {
  const [latest, violations, isFlagged, entries] = await Promise.all([
    $.state.get(auditLatest),
    $.state.get(auditViolations),
    $.state.get(flagged),
    $.state.get(guardEntries),
  ])
  let hits: ReturnType<typeof observe>['hits'] = []
  await update($, seen, was => {
    const step = observe(was, { latest: latest.value, violations: violations.value, isFlagged: isFlagged.value, entries: entries.value })
    hits = step.hits
    return step.seen
  })
  if (hits.length === 0) return
  const [sessionId, at] = await Promise.all([$.session.id(), $.clock.now()])
  await mutate($, was => addHits(was, hits, sessionId, at))
}

async function setRule($: EngineInterface, rule: string, isPromoted: boolean): Promise<void> {
  const at = await $.clock.now()
  await mutate($, was => (isPromoted ? promote(was, rule, at) : dismiss(was, rule)))
}

export const register: Register = (on, options) => {
  const isEnabled = options.enabled !== false
  const minCount = typeof options.minCount === 'number' && options.minCount > 0 ? options.minCount : 8
  const minSessions = typeof options.minSessions === 'number' && options.minSessions > 0 ? options.minSessions : 3

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'rule-promote',
      description: '何度も指摘されたルールと常設ルールを表示（promote <rule> / dismiss <rule> / text）',
      argumentHint: '[promote <rule> | dismiss <rule> | text]',
    })
    if (isEnabled) {
      const stored = fromStore(await $.store.get(STORE_KEY))
      await update($, book, () => stored)
      // Fixed for the session: a rule approved now reaches the next session's prompt.
      await update($, section, () => sectionText(stored))
    }
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const text = isEnabled ? await read($, section) : null
    if (text === null) return composed
    return { sections: [...composed.sections.filter(s => s.id !== SECTION_ID), { id: SECTION_ID, text, scope: 'session' as const }] }
  }).catch(($, e, next) => next(e))

  // self-audit's audit lands after the turn and done-gate raises its flag at turn.complete:
  // the next prompt sees both, and session.end sees what the last turn left.
  on('prompt.submit', async ($, e, next) => {
    if (isEnabled) await sweep($)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (isEnabled && e.agentId === undefined) await sweep($).catch(err => $.ui.log(`rule-promote: ${String(err)}`, { to: 'debug' }))
    return done
  })

  on('session.end', async ($, e, next) => {
    if (isEnabled) await sweep($).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!isEnabled || e.props.hasSurvey) return next(e)
    const silenced = (await $.state.get(muted)).value ?? []
    const later = await read($, snoozed)
    const top = candidatesOf(await read($, book), silenced, minCount, minSessions).find(c => !later.includes(c.rule))
    if (top === undefined) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Box>
          <Text color="magenta" wrap="truncate-end">
            「{labelOf(top.rule)}」が {top.sessions} セッションで {top.n} 回指摘されています。常設ルールにしますか（次のセッションから）{' '}
          </Text>
          <Button
            key="promote"
            label="常設にする"
            variant="primary"
            onPress={async () => {
              await setRule($, top.rule, true)
              $.ui.toast(`${labelOf(top.rule)} を常設ルールにしました。次のセッションの system prompt から入ります。`)
            }}
          />
          <Button key="dismiss" label="却下" onPress={() => setRule($, top.rule, false)} />
          <Button key="later" label="あとで" role="dismiss" onPress={() => update($, snoozed, list => [...list, top.rule])} />
        </Box>
        {below}
      </Box>
    )
  })

  on('command.run', { command: 'rule-promote' }, async ($, e) => {
    const [verb = '', rule = ''] = e.args.trim().split(/\s+/)
    const silenced = (await $.state.get(muted)).value ?? []
    if (verb === 'text') {
      const now = sectionText(await read($, book))
      return { text: now === null ? '常設ルールはありません。' : `次のセッションの system prompt に入る文面（CLAUDE.md に写すこともできます）:\n\n${now}` }
    }
    if (verb === 'promote' || verb === 'dismiss') {
      if (!isPromotable(rule)) return { text: `${rule || '(なし)'} は扱えるルールではありません。例: self-audit:R3, done-gate:unverified, assertion-guard:removed` }
      await setRule($, rule, verb === 'promote')
      return { text: verb === 'promote' ? `${labelOf(rule)} を常設ルールにしました。次のセッションから効きます。` : `${labelOf(rule)} を却下しました（常設からも外しました）。次のセッションから効きます。` }
    }
    const state = isEnabled ? '有効' : '無効（/plugin configure rule-promote で有効化）'
    return { text: [`rule-promote: ${state}`, ...reportLines(await read($, book), silenced, minCount, minSessions)].join('\n') }
  })
}
