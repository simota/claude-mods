/** What happened after a finding: it held (tp), it did not (fp), or nothing observable decided it. */
export type HitVerdictKind = 'tp' | 'fp' | 'unknown'

export type HitVerdict = {
  /** The detector's rule: `done-gate:unverified`, `assertion-guard:<kind>`, `self-audit:R1`, `zukan:recall`. */
  rule: string
  verdict: HitVerdictKind
  /** The outcome that decided it, in a few words. */
  why: string
  /** What the finding and its outcome were (the command, the lines, the quote), for a person to judge the verdict by hand. */
  evidence?: string
  at: number
}

/** Across sessions: each rule's verdict counts. */
export type HitTable = Record<string, { tp: number; fp: number; unknown: number }>

/** done-gate's unverified flag: not raised, raised and waiting for a check, or decided while the flag still stands. */
export type HitDoneGate = 'idle' | 'open' | 'settled'

/** A line of the edited file and how many times it occurred when the finding was opened. */
export type HitMark = { side: 'before' | 'after'; line: string; count: number }

/** One finding's rule (`assertion-guard:<kind>`) and its before and after lines. */
export type HitMarks = { rule: string; before?: HitMark; after?: HitMark }

/** One assertion-guard entry waiting for a revert or a review left standing. */
export type HitAssertion = {
  path: string
  /** The rules still open: a rule leaves once its weakening is undone. */
  rules: string[]
  /** Per finding: its rule, and its before line and after line as counted in the file. */
  marks: HitMarks[]
  /** The turn number when the person was first seen to have reviewed it. */
  reviewedTurn?: number
}

/** The rules self-audit flagged on its latest audited reply, waiting for the next audited reply. */
export type HitAudit = {
  turnId: string
  rules: string[]
  /** Per rule, the quote and reason self-audit gave, kept as evidence for the verdict. Absent on audits held by 0.1.x. */
  quotes?: Record<string, string>
}

/** A recalled zukan fix waiting for the error to be got past. */
export type HitRecall = { key: string; failed: string; suggested: string; openedAt: number }

/** One owner for detector observations; claiming a finding also queues its verdict. */
export type HitHoldings = {
  doneGate: HitDoneGate
  assertions: Record<string, HitAssertion>
  seen: string[]
  audit: HitAudit | null
  recalls: Record<string, HitRecall>
  turn: number
  /** The latest observed detector revisions; a delayed scope snapshot must not rewind them. */
  sources: { audit: number; guard: number; flag: number; pendingErrors: number; fixes: number }
}

export type HitBook = { version: 1; table: HitTable; applied: Record<string, number> }

/** A settled observation retained for retry until both storage and session state acknowledge it. */
export type HitBatch = {
  sessionId: string
  sequence: number
  verdicts: HitVerdict[]
  /** The repository (or cwd) the session ran in. Absent on batches queued by 0.1.x. */
  repo?: string
}

/** One decided (tp or fp) verdict kept across sessions, masked and clipped, for the hand review. */
export type HitLogEntry = {
  /** `<sessionId>:<batch sequence>:<index>`: a retried batch is not logged twice. */
  id: string
  rule: string
  verdict: 'tp' | 'fp'
  why: string
  evidence: string
  at: number
  sessionId: string
  repo: string
}

export type HitLog = { version: 1; entries: HitLogEntry[] }

/** A person's judgement of one sampled verdict: the mod's verdict was right (agree) or wrong (disagree). */
export type HitJudgement = 'agree' | 'disagree'

export type HitReviewItem = HitLogEntry & { judgement?: HitJudgement; judgedAt?: number }

/** A finished or abandoned draw: what the decision record's refute_by (b) reads. */
export type HitReviewResult = { drawnAt: number; size: number; judged: number; disagree: number; closedAt: number }

/** The current random sample under hand review, and the results of earlier ones. */
export type HitReview = {
  version: 1
  /** When the current sample was drawn (also its seed); 0 when none has been drawn. */
  drawnAt: number
  /** Decided verdicts in the log when the sample was drawn. */
  population: number
  items: HitReviewItem[]
  history: HitReviewResult[]
}

export type HitTracker = {
  holdings: HitHoldings
  nextBatch: number
  pending: HitBatch[]
  table: HitTable
  last: HitVerdict[]
}

declare module 'claude-code' {
  interface PluginState {
    'hit-rate': {
      /** Mirror of the stored table, for /hit-rate and for loopback. */
      table: HitTable
      /** Rules with enough verdicts and a precision below the threshold: loopback does not feed them. */
      muted: string[]
      doneGate: HitDoneGate
      assertions: Record<string, HitAssertion>
      /** assertion-guard entry ids already opened, so a settled one is not opened again. */
      seen: string[]
      audit: HitAudit | null
      recalls: Record<string, HitRecall>
      /** Main-loop turns started this session. */
      turn: number
      /** The latest verdicts of this session, newest last. */
      last: HitVerdict[]
      /** Mirror of the stored hand review, for its pane. */
      review: HitReview
      /** Owns observations and their outbox atomically; the fields above remain public mirrors. */
      tracker: HitTracker
    }
  }
}
