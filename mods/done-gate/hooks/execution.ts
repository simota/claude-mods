import { isFailedVerification, isVerification } from './shell'

export type Completion = { kind: 'success' } | { kind: 'failure'; code: number } | { kind: 'incomplete' }

type BashInput = { run_in_background?: boolean }
type BashResult = { deny?: unknown; isError?: boolean; text?: string; result?: unknown }

/** The host puts a failed shell's exit status at the start of its tool result. */
export const exitCodeOf = (text: string): number | undefined => {
  const match = /^Exit code (\d{1,3})\b/.exec(text.slice(0, 32))
  return match === null ? undefined : Number(match[1])
}

/** Starting a task, interruption and a tool error without an exit status prove no completed run. */
export function completionOf(input: BashInput, ran: BashResult): Completion {
  if (ran.deny !== undefined || input.run_in_background === true) return { kind: 'incomplete' }
  const result = ran.result
  if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
    if (('interrupted' in result && result.interrupted === true) ||
      ('backgroundTaskId' in result && result.backgroundTaskId !== undefined) ||
      ('timedOutAfterMs' in result && result.timedOutAfterMs !== undefined)) return { kind: 'incomplete' }
  }
  if (ran.isError !== true) return { kind: 'success' }
  const code = exitCodeOf(ran.text ?? '')
  // 126/127 mean the command could not run, rather than a check having failed.
  return code === undefined || code === 0 || code === 126 || code === 127 || code > 255
    ? { kind: 'incomplete' }
    : { kind: 'failure', code }
}

/** Success and failure need separate shell proofs: a failed prefix/suffix is not a failed check. */
export function verificationVerdict(command: string, completion: Completion): 'passed' | 'failed' | 'unknown' {
  if (completion.kind === 'success' && isVerification(command)) return 'passed'
  if (completion.kind === 'failure' && isFailedVerification(command)) return 'failed'
  return 'unknown'
}

/**
 * A check covers only edits finished before it began. The finish call includes the
 * observer's state writes, so another result cannot clear a pending edit between them.
 * This lives with a registration; reloading the module also ends its in-flight calls.
 */
export function editClock() {
  let revision = 0
  let active = 0
  return {
    begin() {
      revision += 1
      active += 1
      const started = revision
      let finished = false
      return {
        // A Bash call can write and then check its own edit. Only that call may
        // use this span; another edit starting or ending invalidates it too.
        isCurrent: () => !finished && active === 1 && revision === started,
        finish() {
          if (finished) return
          finished = true
          active -= 1
          revision += 1
        },
      }
    },
    snapshot: () => active === 0 ? revision : undefined,
    isCurrent: (ticket: number | undefined) => ticket !== undefined && active === 0 && ticket === revision,
  }
}
