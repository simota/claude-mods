// The hand review the decision record is judged by (.genius/decisions/hit-rate.md, refute_by (b)):
// "a hand review of 20 random verdicts disagrees with the mod's verdict on more than 4". The table
// keeps only counts, so each decided verdict is also logged with what decided it, and a review is a
// random sample of that log a person marks right or wrong. Pure: the hooks module stores and draws.

import type { HitBatch, HitJudgement, HitLog, HitLogEntry, HitReview, HitReviewItem, HitReviewResult } from '../types'
import { maskedOf } from './mask'

/** Decided verdicts kept across sessions, newest last; about 0.5 KB each. */
export const LOG_KEPT = 500
/** The sample the decision record names. */
export const REVIEW_SIZE = 20
/** More disagreements than this in a sample of REVIEW_SIZE refutes the verdict rules. */
export const REFUTE_ABOVE = 4
export const HISTORY_KEPT = 10
export const EVIDENCE_CHARS = 400
const WHY_CHARS = 160

/** Masked first, then cut: a cut made first could leave part of a key that no longer matches its shape. */
export function clipped(text: string, max: number): string {
  const masked = maskedOf(text.replace(/\s+/g, ' ').trim())
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked
}

const isEntry = (x: unknown): x is HitLogEntry => {
  if (typeof x !== 'object' || x === null) return false
  const e = x as Record<string, unknown>
  return typeof e.id === 'string' && typeof e.rule === 'string' && (e.verdict === 'tp' || e.verdict === 'fp')
    && typeof e.why === 'string' && typeof e.evidence === 'string' && typeof e.at === 'number'
    && typeof e.sessionId === 'string' && typeof e.repo === 'string'
}

export const emptyLog = (): HitLog => ({ version: 1, entries: [] })

export function logFromStore(value: unknown): HitLog {
  if (typeof value !== 'object' || value === null || !('entries' in value) || !Array.isArray(value.entries)) return emptyLog()
  return { version: 1, entries: value.entries.filter(isEntry).slice(-LOG_KEPT) }
}

/** The batch's decided verdicts as log entries; unknown verdicts are never counted, so never reviewed. */
export function entriesOf(batch: HitBatch, fallbackRepo: string): HitLogEntry[] {
  const repo = batch.repo ?? fallbackRepo
  return batch.verdicts.flatMap((v, i): HitLogEntry[] => v.verdict === 'unknown' ? [] : [{
    id: `${batch.sessionId}:${batch.sequence}:${i}`,
    rule: v.rule,
    verdict: v.verdict,
    why: clipped(v.why, WHY_CHARS),
    evidence: clipped(v.evidence ?? '', EVIDENCE_CHARS),
    at: v.at,
    sessionId: batch.sessionId,
    repo,
  }])
}

/** Appends what the log does not hold yet; the same batch flushed again returns the log itself. */
export function appendLog(log: HitLog, added: readonly HitLogEntry[]): HitLog {
  const held = new Set(log.entries.map(e => e.id))
  const fresh = added.filter(e => !held.has(e.id))
  if (fresh.length === 0) return log
  return { version: 1, entries: [...log.entries, ...fresh].slice(-LOG_KEPT) }
}

// ---- the review -------------------------------------------------------------------------------

export const emptyReview = (): HitReview => ({ version: 1, drawnAt: 0, population: 0, items: [], history: [] })

const isResult = (x: unknown): x is HitReviewResult => {
  if (typeof x !== 'object' || x === null) return false
  const r = x as Record<string, unknown>
  return ['drawnAt', 'size', 'judged', 'disagree', 'closedAt'].every(k => typeof r[k] === 'number')
}

export function reviewFromStore(value: unknown): HitReview {
  if (typeof value !== 'object' || value === null) return emptyReview()
  const v = value as Record<string, unknown>
  const items = Array.isArray(v.items)
    ? v.items.filter(isEntry).map((one): HitReviewItem => {
      const raw = one as HitReviewItem
      const judgement = raw.judgement === 'agree' || raw.judgement === 'disagree' ? raw.judgement : undefined
      const { judgement: _, judgedAt: __, ...entry } = raw
      return judgement === undefined ? entry : { ...entry, judgement, judgedAt: typeof raw.judgedAt === 'number' ? raw.judgedAt : 0 }
    })
    : []
  return {
    version: 1,
    drawnAt: typeof v.drawnAt === 'number' ? v.drawnAt : 0,
    population: typeof v.population === 'number' ? v.population : items.length,
    items,
    history: Array.isArray(v.history) ? v.history.filter(isResult).slice(-HISTORY_KEPT) : [],
  }
}

/** A small seeded generator (mulberry32): the same seed draws the same sample, so a draw can be checked. */
function generator(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Up to `size` entries, each equally likely, without repeats (a partial Fisher–Yates shuffle); oldest first. */
export function sample(entries: readonly HitLogEntry[], size: number, seed: number): HitLogEntry[] {
  const pool = [...entries]
  const next = generator(seed)
  const take = Math.min(size, pool.length)
  for (let i = 0; i < take; i += 1) {
    const j = i + Math.floor(next() * (pool.length - i))
    const held = pool[i] as HitLogEntry
    pool[i] = pool[j] as HitLogEntry
    pool[j] = held
  }
  return pool.slice(0, take).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
}

export const judgedOf = (review: HitReview): number => review.items.filter(one => one.judgement !== undefined).length
export const disagreeOf = (review: HitReview): number => review.items.filter(one => one.judgement === 'disagree').length

/** The current sample as a result, when something in it was judged: an untouched sample measured nothing. */
function resultOf(review: HitReview, closedAt: number): HitReviewResult[] {
  if (review.drawnAt === 0 || judgedOf(review) === 0) return []
  return [{ drawnAt: review.drawnAt, size: review.items.length, judged: judgedOf(review), disagree: disagreeOf(review), closedAt }]
}

export type Redraw = { review: HitReview; outcome: 'drawn' | 'empty' | 'unfinished' }

/**
 * A new sample replaces the current one, whose result moves to the history. A sample partly
 * judged is kept unless `isForced`, so a stray command does not throw judgements away.
 */
export function redraw(review: HitReview, log: HitLog, at: number, isForced: boolean): Redraw {
  const judged = judgedOf(review)
  if (!isForced && judged > 0 && judged < review.items.length) return { review, outcome: 'unfinished' }
  if (log.entries.length === 0) return { review, outcome: 'empty' }
  const history = [...review.history, ...resultOf(review, at)].slice(-HISTORY_KEPT)
  return {
    review: { version: 1, drawnAt: at, population: log.entries.length, items: sample(log.entries, REVIEW_SIZE, at), history },
    outcome: 'drawn',
  }
}

/**
 * Marks one item of the sample drawn at `drawnAt`. A press on a sample another session has
 * replaced meanwhile changes nothing (the same review object comes back).
 */
export function judge(review: HitReview, drawnAt: number, id: string, judgement: HitJudgement | null, at: number): HitReview {
  if (review.drawnAt !== drawnAt) return review
  const index = review.items.findIndex(one => one.id === id)
  const one = review.items[index]
  if (one === undefined || (one.judgement ?? null) === judgement) return review
  const { judgement: _, judgedAt: __, ...entry } = one
  const changed: HitReviewItem = judgement === null ? entry : { ...entry, judgement, judgedAt: at }
  return { ...review, items: review.items.map((item, i) => (i === index ? changed : item)) }
}

/** Where the sample stands against refute_by (b), in one line. */
export function standing(review: HitReview): string {
  const size = review.items.length
  if (size === 0) return '手作業レビュー: まだ抽出していません（/hit-rate review）'
  const judged = judgedOf(review)
  const disagree = disagreeOf(review)
  const head = `手作業レビュー: ${judged}/${size} 件判定済み · 不一致 ${disagree}`
  if (size < REVIEW_SIZE) return `${head} — 記録された判定が ${size} 件しかなく、決定記録の (b)（${REVIEW_SIZE} 件中 ${REFUTE_ABOVE + 1} 件以上の不一致で反証）は判断できません`
  if (disagree > REFUTE_ABOVE) return `${head} — (b) の反証条件（不一致が ${REFUTE_ABOVE} 件超）を満たしました: 判定ルールの見直しが必要です`
  if (judged === size) return `${head} — (b) では反証されません（不一致 ${REFUTE_ABOVE} 件以下）`
  return `${head} — 残り ${size - judged} 件`
}

/** Per rule, how many sampled verdicts the person found wrong: which verdict rule to fix. */
export function disagreementsByRule(review: HitReview): string[] {
  const counts = new Map<string, { judged: number; disagree: number }>()
  for (const one of review.items) {
    if (one.judgement === undefined) continue
    const row = counts.get(one.rule) ?? { judged: 0, disagree: 0 }
    counts.set(one.rule, { judged: row.judged + 1, disagree: row.disagree + (one.judgement === 'disagree' ? 1 : 0) })
  }
  return [...counts].filter(([, r]) => r.disagree > 0).sort(([a], [b]) => a.localeCompare(b))
    .map(([rule, r]) => `${rule}: 不一致 ${r.disagree}/${r.judged}`)
}

const MARK: Record<HitJudgement, string> = { agree: '✓ 合っている', disagree: '✗ 間違っている' }

export const markOf = (one: HitReviewItem): string => (one.judgement === undefined ? '未判定' : MARK[one.judgement])

const stamp = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** One sampled verdict as text: number, verdict, rule, when, where; then why and the evidence. */
export function itemLines(one: HitReviewItem, n: number): string[] {
  return [
    `${n}. [${markOf(one)}] ${one.verdict.toUpperCase()} ${one.rule}  ${stamp(one.at)} UTC  ${one.repo}`,
    `   判定の理由: ${one.why}`,
    `   根拠: ${one.evidence === '' ? '（記録なし）' : one.evidence}`,
  ]
}

/** The review as text, for a surface that seats no pane and for `/hit-rate review list`. */
export function reviewText(review: HitReview): string {
  const past = review.history.map(r => `- ${stamp(r.drawnAt)} 抽出: ${r.judged}/${r.size} 件判定 · 不一致 ${r.disagree}`)
  return [
    standing(review),
    ...(review.items.length === 0 ? [] : [`母集団: 記録済みの判定 ${review.population} 件から無作為に ${review.items.length} 件（${stamp(review.drawnAt)} UTC 抽出）`]),
    ...disagreementsByRule(review),
    ...review.items.flatMap((one, i) => itemLines(one, i + 1)),
    ...(review.items.length === 0 ? [] : ['判定: /hit-rate review agree <番号> · disagree <番号> · clear <番号>（ペインのボタンと同じ）']),
    ...(past.length === 0 ? [] : ['これまでの抽出:', ...past]),
  ].join('\n')
}
