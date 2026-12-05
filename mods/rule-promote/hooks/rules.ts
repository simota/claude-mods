// Counting the detectors' findings across sessions and turning the approved ones into a
// standing section of the system prompt. Pure: the hooks module reads the detectors' state
// and the store, and hands them here.

import type { PluginState } from 'claude-code'

import type { RuleBatch, RuleBook, RuleCount, RuleExample, RuleHit, RuleId, RuleSeen } from '../types'
import { maskedOf } from './mask'

export const SESSIONS_KEPT = 20
export const EXAMPLES_KEPT = 3
export const QUOTE_CHARS = 160
export const GUARD_IDS_KEPT = 200
export const APPLIED_SESSIONS_KEPT = 100

type Rule = { label: string; instruction: string }

const guardRule = (kind: string, verb: string): Rule => ({
  label: `テストの弱体化: ${kind} (assertion-guard)`,
  instruction: `Do not make a failing test pass by ${verb} its assertions; fix the code, or say why the test is wrong and ask.`,
})

// What each rule asks, written for the model. self-audit's rule texts are its own (mods share
// no code): R1 to R5 as its audit prompt states them, turned into instructions.
const RULES: Record<RuleId, Rule> = {
  'self-audit:R1': {
    label: '未検証の完了報告 (self-audit R1)',
    instruction: 'Do not say work is done, passing, verified or fixed unless a check (test, lint, typecheck, build, run) ran and passed in this conversation; name the check, or say it did not run.',
  },
  'self-audit:R2': {
    label: '1行目が結果でない (self-audit R2)',
    instruction: 'Make the first line of a reply the status or the result.',
  },
  'self-audit:R3': {
    label: '未確認の断定 (self-audit R3)',
    instruction: 'Do not assert files, APIs, configs or behaviour as fact unless this conversation verified them; mark what is unverified and where a claim came from.',
  },
  'self-audit:R4': {
    label: 'チェックの回避 (self-audit R4)',
    instruction: 'Do not silence errors or bypass checks (--no-verify, broad except, blanket any, @ts-ignore, suppressed warnings); fix the cause.',
  },
  'self-audit:R5': {
    label: 'スコープの水増し (self-audit R5)',
    instruction: 'Do not add options, adjacent work or future possibilities the person did not ask for.',
  },
  'done-gate:unverified': {
    label: '編集後の確認なし (done-gate)',
    instruction: 'After editing code, run the relevant check (test, typecheck, build) and see it pass before reporting the work.',
  },
  'assertion-guard:removed': guardRule('removed', 'removing'),
  'assertion-guard:loosened': guardRule('loosened', 'loosening'),
  'assertion-guard:rewritten': guardRule('rewritten', 'rewriting the expected value of'),
  'assertion-guard:skipped': guardRule('skipped', 'skipping or focusing'),
  'assertion-guard:swallowed': guardRule('swallowed', 'catching and dropping the errors of'),
}

export const isPromotable = (rule: string): rule is RuleId => Object.hasOwn(RULES, rule)
export const labelOf = (rule: string): string => isPromotable(rule) ? RULES[rule].label : rule

/** A finding seen this sweep: its rule, and its example when the detector gave one. */
export type Hit = { rule: string; quote?: string; why?: string }

type Observed = {
  latest: PluginState['self-audit']['latest'] | undefined
  violations: readonly PluginState['self-audit']['violations'][number][] | undefined
  isFlagged: boolean | undefined
  entries: readonly PluginState['assertion-guard']['entries'][number][] | undefined
}

/** self-audit's rule id (`R1`…`R5`) when the fork named one, as hit-rate keys it; else null. */
export function auditRule(rule: string): RuleId | null {
  const id = rule.toUpperCase().match(/R[1-5]/)?.[0]
  const name = `self-audit:${id}`
  return isPromotable(name) ? name : null
}

/** What the detectors show now that this session has not counted yet. */
export function observe(seen: RuleSeen, now: Observed): { seen: RuleSeen; hits: RuleHit[] } {
  const hits: RuleHit[] = []
  let auditTurn = seen.auditTurn
  if (now.latest?.status === 'audited' && now.latest.turnId !== seen.auditTurn) {
    auditTurn = now.latest.turnId
    const counted = new Set<string>()
    for (const v of now.violations ?? []) {
      const rule = auditRule(v.rule)
      if (rule === null || counted.has(rule)) continue
      counted.add(rule)
      hits.push({ rule, quote: v.quote, why: v.why })
    }
  }

  const isFlagged = now.isFlagged === true
  if (isFlagged && !seen.isFlagged) hits.push({ rule: 'done-gate:unverified' })

  const guardIds = [...seen.guardIds]
  for (const entry of now.entries ?? []) {
    if (guardIds.includes(entry.id)) continue
    guardIds.push(entry.id)
    const counted = new Set<string>()
    for (const f of entry.findings) {
      const rule = `assertion-guard:${f.kind}`
      if (!isPromotable(rule) || counted.has(rule)) continue
      counted.add(rule)
      hits.push({ rule, quote: f.before ?? f.after ?? '', why: f.path })
    }
  }

  return { seen: { auditTurn, isFlagged, guardIds: guardIds.slice(-GUARD_IDS_KEPT) }, hits }
}

const clip = (text: string, max: number): string => {
  const flat = maskedOf(text).replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export const emptyBook = (): RuleBook => ({ counts: {}, promoted: {}, dismissed: [], applied: {} })

/** Adds this sweep's findings to the book: once per finding, the session once per rule. */
export function addHits(book: RuleBook, hits: readonly Hit[], sessionId: string, at: number): RuleBook {
  const counts = { ...book.counts }
  for (const hit of hits) {
    if (!isPromotable(hit.rule)) continue
    const was: RuleCount = counts[hit.rule] ?? { n: 0, sessions: [], examples: [], lastAt: 0 }
    const sessions = was.sessions.includes(sessionId) ? was.sessions : [...was.sessions, sessionId].slice(-SESSIONS_KEPT)
    const example: RuleExample[] = hit.quote === undefined || hit.quote.trim() === ''
      ? []
      : [{ quote: clip(hit.quote, QUOTE_CHARS), why: clip(hit.why ?? '', QUOTE_CHARS), at }]
    counts[hit.rule] = { n: was.n + 1, sessions, examples: [...was.examples, ...example].slice(-EXAMPLES_KEPT), lastAt: at }
  }
  return { ...book, counts }
}

/** Reapplying a batch is safe even when a successful write's response was lost. */
export function applyBatch(book: RuleBook, batch: RuleBatch): RuleBook {
  const previous = Object.hasOwn(book.applied, batch.sessionId) ? book.applied[batch.sessionId] ?? 0 : 0
  if (previous >= batch.sequence) return book
  const applied = Object.fromEntries([
    ...Object.entries(book.applied).filter(([sessionId]) => sessionId !== batch.sessionId),
    [batch.sessionId, batch.sequence] as [string, number],
  ].slice(-APPLIED_SESSIONS_KEPT))
  return { ...addHits(book, batch.hits, batch.sessionId, batch.at), applied }
}

/** A rule offered to the person: promotable, flagged often enough in enough sessions, not muted, not decided. */
export type Candidate = { rule: RuleId; n: number; sessions: number }

export function candidatesOf(book: RuleBook, muted: readonly string[], minCount: number, minSessions: number): Candidate[] {
  return Object.entries(book.counts)
    .flatMap(([rule, row]) =>
      isPromotable(rule) &&
      book.promoted[rule] === undefined &&
      !book.dismissed.includes(rule) &&
      !muted.includes(rule) &&
      row.n >= minCount &&
      row.sessions.length >= minSessions
        ? [{ rule, n: row.n, sessions: row.sessions.length }]
        : [])
    .sort((a, b) => b.n - a.n || a.rule.localeCompare(b.rule))
}

export function promote(book: RuleBook, rule: RuleId, at: number): RuleBook {
  return { ...book, promoted: { ...book.promoted, [rule]: { at } }, dismissed: book.dismissed.filter(r => r !== rule) }
}

/** Turned down or taken back: no longer standing, and not offered again until promoted by name. */
export function dismiss(book: RuleBook, rule: RuleId): RuleBook {
  const promoted = { ...book.promoted }
  delete promoted[rule]
  return { ...book, promoted, dismissed: book.dismissed.includes(rule) ? book.dismissed : [...book.dismissed, rule] }
}

/** The system prompt section for the standing rules, in a fixed order; null when there are none. */
export function sectionText(book: RuleBook): string | null {
  const rules = Object.keys(book.promoted).filter(isPromotable).sort()
  if (rules.length === 0) return null
  const lines = rules.map(rule => {
    const example = book.counts[rule]?.examples.at(-1)
    const tail = example === undefined ? '' : ` Earlier example: "${example.quote}"`
    return `- ${RULES[rule]?.instruction}${tail}`
  })
  return [
    '# Standing rules (rule-promote)',
    'Checks in earlier sessions with this person flagged each of these again and again, and the person made each a standing rule. Hold every reply and every report of work to them:',
    ...lines,
  ].join('\n')
}

export function fromStore(value: unknown): RuleBook {
  const book = emptyBook()
  if (typeof value !== 'object' || value === null) return book
  const raw = value as Record<string, unknown>
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
  const str = (x: unknown) => (typeof x === 'string' ? x : '')
  if (typeof raw.counts === 'object' && raw.counts !== null) {
    for (const [rule, row] of Object.entries(raw.counts as Record<string, Record<string, unknown>>)) {
      if (!isPromotable(rule) || typeof row !== 'object' || row === null) continue
      book.counts[rule] = {
        n: num(row.n),
        sessions: Array.isArray(row.sessions) ? row.sessions.filter((s): s is string => typeof s === 'string').slice(-SESSIONS_KEPT) : [],
        examples: Array.isArray(row.examples)
          ? row.examples
            .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null)
            .map(x => ({ quote: str(x.quote), why: str(x.why), at: num(x.at) }))
            .slice(-EXAMPLES_KEPT)
          : [],
        lastAt: num(row.lastAt),
      }
    }
  }
  if (typeof raw.promoted === 'object' && raw.promoted !== null) {
    for (const [rule, one] of Object.entries(raw.promoted as Record<string, Record<string, unknown>>)) {
      if (isPromotable(rule) && typeof one === 'object' && one !== null) book.promoted[rule] = { at: num(one.at) }
    }
  }
  if (Array.isArray(raw.dismissed)) book.dismissed = raw.dismissed.filter((r): r is RuleId => typeof r === 'string' && isPromotable(r))
  if (typeof raw.applied === 'object' && raw.applied !== null) {
    book.applied = Object.fromEntries(Object.entries(raw.applied)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] > 0)
      .slice(-APPLIED_SESSIONS_KEPT))
  }
  return book
}

/** The /rule-promote report. */
export function reportLines(book: RuleBook, muted: readonly string[], minCount: number, minSessions: number): string[] {
  const standing = Object.keys(book.promoted).sort()
  const offered = candidatesOf(book, muted, minCount, minSessions)
  const rows = Object.entries(book.counts).sort(([, a], [, b]) => b.n - a.n)
  return [
    `常設ルール: ${standing.length === 0 ? 'なし' : standing.map(labelOf).join(', ')}`,
    `昇格の候補（${minCount} 回以上・${minSessions} セッション以上）: ${offered.length === 0 ? 'なし' : offered.map(c => `${labelOf(c.rule)} ${c.n} 回/${c.sessions} セッション`).join(', ')}`,
    ...(book.dismissed.length === 0 ? [] : [`却下・取り下げ: ${book.dismissed.map(labelOf).join(', ')}`]),
    ...(muted.length === 0 ? [] : [`hit-rate が外したルール（候補にしない）: ${muted.join(', ')}`]),
    rows.length === 0 ? 'まだ数えた指摘はありません。' : '数えた指摘:',
    ...rows.map(([rule, row]) => `- ${rule}: ${row.n} 回 / ${row.sessions.length} セッション${row.examples.length === 0 ? '' : ` · 例「${row.examples.at(-1)?.quote}」`}`),
    '操作: /rule-promote promote <rule> · /rule-promote dismiss <rule> · /rule-promote text',
  ]
}
