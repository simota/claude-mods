export type Severity = 'high' | 'medium' | 'low'

export type Reviewer = 'claude' | 'codex' | 'agy'

/** A bug review asks for no fixed points, so it has no axis and its coverage is empty; the other reviews' state is shaped alike. */
export type Axis = never

export type Coverage = Record<Axis, string>

/** What one reviewer said about a defect. */
export type Opinion = { reviewer: Reviewer; line: number; severity: Severity; title: string; body: string }

/** One defect, with every reviewer's opinion of it; the most severe opinion leads. */
export type Finding = { id: string; file: string; line: number; severity: Severity; title: string; opinions: Opinion[] }

/** What a press reviews: the working tree against the base it forked from, or the uncommitted changes when there is no base. */
export type Scope = { kind: 'uncommitted' } | { kind: 'base'; base: string; mergeBase: string }

export type Diff = { key: string; scope: Scope; files: number; insertions: number; deletions: number }

/** One reviewer within a run: still going with what it is doing, finished with its count, or failed. */
export type Lane = { reviewer: Reviewer; state: 'running' | 'done' | 'failed'; phase: string }

export type Run = { key: string; startedAt: number; elapsedS: number; lanes: Lane[] }

/** What the reviewers were handed as the change's intent: the session's brief, how many commit messages, and why there is no brief. */
export type IntentNote = { brief: string; briefSkipped: string | null; commits: number }

/**
 * A run in which at least one reviewer answered. `failures` names the reviewers that did not:
 * the result is partial then, and its findings never stand for theirs; so is one a reviewer saw only part of.
 */
export type Result = {
  key: string
  scope: Scope
  findings: Finding[]
  /** `isCut`: the diff was too long to hand this reviewer whole, so what it found covers only part. */
  reviews: { reviewer: Reviewer; summary: string; count: number; isCut: boolean; coverage: Coverage }[]
  failures: { reviewer: Reviewer; error: string }[]
  intent: IntentNote
  finishedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'bug-review': {
      diff: Diff | null
      run: Run | null
      result: Result | null
      /** Every reviewer failed: there is no result to show. */
      error: string | null
      measurementError: string | null
      dismissed: string[]
      /** The closed diff key, or error:<message> when only a failure's band was dismissed. */
      hiddenFor: string | null
    }
  }
}
