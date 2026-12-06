/** One finding kept as an example of its rule: credentials masked, cut short. */
export type RuleExample = { quote: string; why: string; at: number }

export type RuleId =
  | `self-audit:R${1 | 2 | 3 | 4 | 5}`
  | 'done-gate:unverified'
  | `assertion-guard:${'removed' | 'loosened' | 'rewritten' | 'skipped' | 'swallowed'}`

export type RuleHit = { rule: RuleId; quote?: string; why?: string }

/** Across sessions: how often a rule was flagged, in which sessions, and its latest examples. */
export type RuleCount = {
  n: number
  /** The latest sessions it was flagged in, each once. */
  sessions: string[]
  examples: RuleExample[]
  lastAt: number
}

/** What the store keeps: the counts, the rules the person made standing, and the ones they turned down. */
export type RuleBook = {
  counts: Partial<Record<RuleId, RuleCount>>
  promoted: Partial<Record<RuleId, { at: number }>>
  dismissed: RuleId[]
  /** Latest applied batch per recent session: retries must not add the same findings again. */
  applied: Record<string, number>
}

/** What this session has already counted, so a finding is counted once. */
export type RuleSeen = {
  /** The self-audit reply whose violations were counted last. */
  auditTurn: string | null
  /** done-gate's flag as last seen: a rise counts, a flag left standing does not. */
  isFlagged: boolean
  /** assertion-guard entry ids already counted. */
  guardIds: string[]
}

/** A captured observation waits here until the store has accepted it, even if the detectors move on. */
export type RuleBatch = {
  sessionId: string
  sequence: number
  at: number
  hits: RuleHit[]
  seen: RuleSeen
}

declare module 'claude-code' {
  interface PluginState {
    'rule-promote': {
      /** Mirror of the stored book. */
      book: RuleBook
      seen: RuleSeen
      pending: RuleBatch | null
      nextBatch: number
      /** The section this session's system prompt carries, fixed at session start; null for none. */
      section: string | null
      /** Rules put off with あとで: not offered again this session. */
      snoozed: string[]
    }
  }
}
