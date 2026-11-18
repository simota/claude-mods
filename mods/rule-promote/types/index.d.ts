/** One finding kept as an example of its rule: credentials masked, cut short. */
export type RuleExample = { quote: string; why: string; at: number }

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
  counts: Record<string, RuleCount>
  promoted: Record<string, { at: number }>
  dismissed: string[]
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

declare module 'claude-code' {
  interface PluginState {
    'rule-promote': {
      /** Mirror of the stored book. */
      book: RuleBook
      seen: RuleSeen
      /** The section this session's system prompt carries, fixed at session start; null for none. */
      section: string | null
      /** Rules put off with あとで: not offered again this session. */
      snoozed: string[]
    }
  }
}
