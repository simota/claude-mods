// What the tests every review mod shares (review.test.tsx, world.tsx) need to know of ux-review.
import type { Coverage } from '../types'

/** What a reviewer that inspected every axis says. */
export const COVERED: Coverage = {
  flow: '保存までの手順を確認',
  hierarchy: '見出しの順を確認',
  layout: '幅 320 まで折り返す',
  consistency: 'Button を再利用',
  states: '空の表示あり',
  feedback: '送信中は無効',
  accessibility: 'ラベルとフォーカスを確認',
  copy: '翻訳キーを使用',
}

export const SAMPLE = {
  icon: '🎨',
  /** How the status line names it. */
  label: '🎨 ux',
  title: 'UX レビュー',
  effort: 'high',
  agyAgent: 'ux_review',
  coverage: COVERED,
  /** A finding's own fields, each holding the text. */
  detail: (text: string) => ({ axis: 'states', situation: text, impact: text, fix: text }),
  /** What the fix prompt shows of that finding's axis. */
  tag: '[状態]',
  /** How the reviewers are told to use the intent. */
  intent: 'Use this intent for the people',
} as const
