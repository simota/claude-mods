// Building a session's snapshot from the other mods' state, keeping one per repository, and
// writing the brief the next session starts from. Pure: the hooks module reads the state and
// the store, and hands them here.

import type { PluginState } from 'claude-code'

import type { HandoffEffect, HandoffSnapshot } from '../types'
import { maskedOf } from './mask'

export const ASK_CHARS = 300
export const ITEMS_KEPT = 5
export const ROOTS_KEPT = 30

type Sources = {
  todos: readonly PluginState['todo-agent']['open'][number][] | undefined
  ledger: readonly PluginState['side-effect-ledger']['entries'][number][] | undefined
  isFlagged: boolean | undefined
  checks: Readonly<PluginState['kachi']['checks']> | undefined
}

export function clipAsk(text: string): string {
  const flat = maskedOf(text).replace(/\s+/g, ' ').trim()
  return flat.length > ASK_CHARS ? `${flat.slice(0, ASK_CHARS - 1)}…` : flat
}

export function snapshotOf(base: { sessionId: string; root: string; at: number; ask: string; turns: number }, s: Sources): HandoffSnapshot {
  const todos = (s.todos ?? []).filter(t => !t.isDone).map(t => t.text).slice(0, ITEMS_KEPT)
  const effects: HandoffEffect[] = (s.ledger ?? [])
    .filter(e => e.isOk && e.undoState === 'unchecked')
    .slice(0, ITEMS_KEPT)
    .map(e => ({ label: e.label, undo: e.undo }))
  const red = Object.entries(s.checks ?? {})
    .filter(([, c]) => c.isRed)
    .map(([key]) => key)
    .slice(0, ITEMS_KEPT)
  return { ...base, todos, effects, isUnverified: s.isFlagged === true, red }
}

/** Keeps `snap` as its repository's, dropping the oldest repositories past the limit. */
export function keep(all: Readonly<Record<string, HandoffSnapshot>>, snap: HandoffSnapshot): Record<string, HandoffSnapshot> {
  const next = { ...all, [snap.root]: snap }
  const roots = Object.keys(next).sort((a, b) => (next[b]?.at ?? 0) - (next[a]?.at ?? 0))
  return Object.fromEntries(roots.slice(0, ROOTS_KEPT).map(root => [root, next[root] as HandoffSnapshot]))
}

export function forget(all: Readonly<Record<string, HandoffSnapshot>>, root: string): Record<string, HandoffSnapshot> {
  const next = { ...all }
  delete next[root]
  return next
}

export function agoOf(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  if (min < 1) return 'たった今'
  if (min < 60) return `${min} 分前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 時間前`
  return `${Math.floor(hours / 24)} 日前`
}

/** The band's one line after the age: what is left, counted. */
export function summaryOf(snap: HandoffSnapshot): string {
  const parts = [
    snap.todos.length > 0 ? `TODO ${snap.todos.length}` : '',
    snap.effects.length > 0 ? `未確認の外部操作 ${snap.effects.length}` : '',
    snap.red.length > 0 ? `赤いチェック ${snap.red.length}` : '',
    snap.isUnverified ? '未検証の編集あり' : '',
  ].filter(p => p !== '')
  const ask = snap.ask.length > 60 ? `${snap.ask.slice(0, 59)}…` : snap.ask
  return [`「${ask}」`, ...parts].join(' · ')
}

/** The prompt the next session starts from, put in for the person to edit and send. */
export function briefOf(snap: HandoffSnapshot, now: number): string {
  const lines = [
    `前回のセッション（${agoOf(now - snap.at)}、${snap.turns} ターン）の続きです。`,
    `前回の最後の依頼: 「${snap.ask}」`,
  ]
  if (snap.todos.length > 0) lines.push('未完了の TODO(agent):', ...snap.todos.map(t => `- ${t}`))
  if (snap.effects.length > 0) lines.push('取り消しを誰も確認していない外部操作:', ...snap.effects.map(e => `- ${e.label}（取り消し: ${e.undo}）`))
  if (snap.red.length > 0) lines.push('赤いまま終わったチェック:', ...snap.red.map(r => `- ${r}`))
  if (snap.isUnverified) lines.push('検証されていない編集が残ったまま終わりました。')
  lines.push('まず今の状態を確かめてから続けてください。')
  return lines.join('\n')
}

const str = (x: unknown) => (typeof x === 'string' ? x : '')
const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, ITEMS_KEPT) : [])

export function fromStore(value: unknown): Record<string, HandoffSnapshot> {
  const all: Record<string, HandoffSnapshot> = {}
  if (typeof value !== 'object' || value === null) return all
  for (const [root, raw] of Object.entries(value as Record<string, Record<string, unknown>>)) {
    if (typeof raw !== 'object' || raw === null || str(raw.ask) === '' || str(raw.sessionId) === '') continue
    all[root] = {
      sessionId: str(raw.sessionId),
      root,
      at: num(raw.at),
      ask: str(raw.ask),
      turns: num(raw.turns),
      todos: strings(raw.todos),
      effects: Array.isArray(raw.effects)
        ? raw.effects
          .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
          .map(e => ({ label: str(e.label), undo: str(e.undo) }))
          .slice(0, ITEMS_KEPT)
        : [],
      isUnverified: raw.isUnverified === true,
      red: strings(raw.red),
    }
  }
  return all
}
