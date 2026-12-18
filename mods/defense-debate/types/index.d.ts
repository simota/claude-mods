export type Severity = 'high' | 'medium' | 'low'

export type Debater = 'claude' | 'codex' | 'agy'

/** What kind of guard is missing. */
export type Category =
  | 'input-validation'
  | 'null-undefined'
  | 'error-handling'
  | 'boundary'
  | 'resource'
  | 'concurrency'
  | 'trust-boundary'
  | 'state-invariant'
  | 'external-failure'
  | 'other'

export type Round = 'hunt' | 'challenge' | 'defend'

/** What one debater said when it raised a hole. */
export type Claim = { debater: Debater; line: number; severity: Severity; category: Category; title: string; body: string; guard: string }

/** What another debater said of a hole it did not raise: agree, disagree, or agree with a correction. */
export type Verdict = { judge: Debater; stance: 'agree' | 'disagree' | 'refine'; severity: Severity; reason: string }

/** What a raiser answered to the objections against its hole. */
export type Answer = { debater: Debater; stance: 'maintain' | 'withdraw'; reason: string }

/**
 * How the debate left a hole. confirmed: others judged it and none disagreed, or, unjudged, two or more raised it on their own in the hunt; disputed: someone disagreed and not every raiser
 * withdrew it; withdrawn: every raiser withdrew it; unchallenged: one debater raised it and nobody else judged it
 * (one debater, a failed round, or raised late in the challenge round).
 */
export type Standing = 'confirmed' | 'disputed' | 'withdrawn' | 'unchallenged'

/** One hole, with every debater's claim of it, the others' verdicts and the raisers' answers. */
export type Hole = {
  id: string
  /** H1, H2, …: how the debaters refer to it. */
  label: string
  file: string
  line: number
  severity: Severity
  category: Category
  title: string
  claims: Claim[]
  verdicts: Verdict[]
  answers: Answer[]
  /** Raised in the challenge round, after reading the others' holes; nobody judged it. */
  isLate: boolean
  standing: Standing
}

/** What a press debates: the working tree against the base it forked from, or the uncommitted changes when there is no base. */
export type Scope = { kind: 'uncommitted' } | { kind: 'base'; base: string; mergeBase: string }

export type Diff = { key: string; scope: Scope; files: number; insertions: number; deletions: number }

/** One debater within a round: still going with what it is doing, finished, or failed. */
export type Lane = { debater: Debater; state: 'running' | 'done' | 'failed'; phase: string }

export type Run = { key: string; round: Round; startedAt: number; elapsedS: number; lanes: Lane[] }

/**
 * A debate in which at least one debater raised its holes. `failures` names who failed in which round:
 * the result is partial then; so is one where a debater saw only part of the diff (`cut`).
 */
export type Result = {
  key: string
  scope: Scope
  holes: Hole[]
  summaries: { debater: Debater; summary: string; count: number }[]
  cut: Debater[]
  failures: { debater: Debater; round: Round; error: string }[]
  commits: number
  finishedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'defense-debate': {
      diff: Diff | null
      run: Run | null
      result: Result | null
      /** No debater raised anything it could stand behind: there is no result to show. */
      error: string | null
      measurementError: string | null
      dismissed: string[]
      /** The closed diff key, or error:<message> when only a failure's band was dismissed. */
      hiddenFor: string | null
    }
  }
}
