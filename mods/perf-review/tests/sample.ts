// What the tests every review mod shares (review.test.tsx, world.tsx) need to know of perf-review.
import type { Coverage } from '../types'

/** What a reviewer that inspected every axis says. */
export const COVERED: Coverage = {
  complexity: 'avg は 1 回の走査',
  io: '呼び出しごとに 1 クエリ',
  data: 'LIMIT 100 を確認',
  memory: '保持なし',
  concurrency: '同期処理のみ',
  recompute: '重複なし',
  client: '該当なし（画面のコードではない）',
  regression: '削除行なし',
}

export const SAMPLE = {
  icon: '⚡',
  /** How the status line names it. */
  label: '⚡ perf',
  title: '性能レビュー',
  effort: 'high',
  agyAgent: 'perf_review',
  coverage: COVERED,
  /** A finding's own fields, each holding the text. */
  detail: (text: string) => ({ axis: 'io', trigger: text, cost: text, fix: text }),
  /** What the fix prompt shows of that finding's axis. */
  tag: '[I/O 往復]',
  /** How the reviewers are told to use the intent. */
  intent: 'Use this intent for the scale',
} as const
