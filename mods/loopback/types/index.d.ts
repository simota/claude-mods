export type LoopbackFinding = {
  source: 'self-audit' | 'done-gate' | 'sandbox-lens'
  /** Names the finding for this session, so the same one is fed once. */
  key: string
  /** The hit-rate rule it is scored under (`self-audit:R1`, `done-gate:unverified`); absent for sandbox-lens. */
  rule?: string
  text: string
}

/** The self-audit rules fed after reply `turnId`, waiting for a later reply's audit. */
export type LoopbackPending = { turnId: string; rules: string[] }

/** Across sessions: rules fed, rules flagged again on the next audited reply, and checks made. */
export type LoopbackOutcomes = { fed: number; repeated: number; checks: number }

export type LoopbackBook = LoopbackOutcomes & { applied: Record<string, number> }

/** The outcome being saved, fixed even if a later audit arrives while storage is unavailable. */
export type LoopbackBatch = { sessionId: string; sequence: number; outcome: { fed: number; repeated: number } }

/** One owner for a waiting audit and the outcomes already claimed for saving. */
export type LoopbackTracker = { pending: LoopbackPending | null; saving: LoopbackBatch[]; nextBatch: number; auditVersion: number }

export type LoopbackLast = { at: number; findings: LoopbackFinding[] }

declare module 'claude-code' {
  interface PluginState {
    loopback: {
      /** Keys of the findings fed this session. */
      fed: string[]
      /** The latest feed, for /loopback. */
      last: LoopbackLast | null
      pending: LoopbackPending | null
      tracker: LoopbackTracker
    }
  }
}
