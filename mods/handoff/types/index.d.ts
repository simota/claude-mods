/** A side effect whose undo nobody checked, as side-effect-ledger keeps it. */
export type HandoffEffect = { label: string; undo: string }

/** What a session left in one repository, kept for the next session there. */
export type HandoffSnapshot = {
  sessionId: string
  /** The repository root, or the working directory outside one. */
  root: string
  at: number
  /** The last prompt the person typed: credentials masked, cut short. */
  ask: string
  /** Main-loop turns that completed. */
  turns: number
  todos: string[]
  effects: HandoffEffect[]
  /** done-gate's flag: edits with no passing check after them. */
  isUnverified: boolean
  /** kachi's checks still red, by name and directory. */
  red: string[]
}

declare module 'claude-code' {
  interface PluginState {
    handoff: {
      /** The last session's snapshot for this repository; null for none or once cleared. */
      previous: HandoffSnapshot | null
      /** Whether the band is down: closed, used, or the person typed something else. */
      isHidden: boolean
      /** This session's last typed prompt; null until the person types one. */
      ask: string | null
      turns: number
    }
  }
}
