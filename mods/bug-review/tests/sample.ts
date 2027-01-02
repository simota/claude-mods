// What the tests every review mod shares (review.test.tsx, world.tsx) need to know of bug-review.

export const SAMPLE = {
  icon: '🔍',
  /** How the status line names it. */
  label: '🔍 bug',
  title: 'バグレビュー',
  effort: 'medium',
  agyAgent: 'bug_review',
  coverage: undefined,
  /** A finding's own fields, each holding the text. */
  detail: (text: string) => ({ body: text }),
  /** What the fix prompt shows of that finding's axis. */
  tag: '',
  /** How the reviewers are told to use the intent. */
  intent: 'Review the change against this intent',
} as const
