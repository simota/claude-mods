// Turning a Check into a verdict on one masker: shared by the tests and the audit matrix.
import fc from 'fast-check'

import { LEAK, SUFFIX } from './arbitraries'
import type { Check } from './history'
import type { Masker } from './versions'

/** Why a masked text breaks the check, or undefined when it holds. */
export function violation(check: Check, mask: Masker, input: unknown): string | undefined {
  if (check.kind === 'no-leak') {
    const text = input as string
    const out = mask(text)
    if (out.includes(LEAK)) return `secret kept: ${JSON.stringify(out)}`
    if (text.endsWith(SUFFIX) && !out.endsWith(SUFFIX)) return `public text after the credential lost: ${JSON.stringify(out)}`
    return undefined
  }
  if (check.kind === 'unchanged') {
    const text = input as string
    const out = mask(text)
    return out === text ? undefined : `public text rewritten: ${JSON.stringify(out)}`
  }
  if (check.kind === 'json') {
    const { text, secretField } = input as { text: string; secretField: string }
    const out = mask(text)
    if (out.includes(LEAK)) return `secret kept: ${JSON.stringify(out)}`
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(out) as Record<string, unknown>
    } catch {
      return `no longer JSON: ${JSON.stringify(out)}`
    }
    if (parsed.public !== 'VISIBLE') return `public field lost: ${JSON.stringify(out)}`
    if (secretField !== '' && parsed[secretField] !== '***') return `credential field not "***": ${JSON.stringify(out)}`
    return undefined
  }
  return linearity(mask, input as string)
}

const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] as number
function timed(mask: Masker, text: string): number {
  const runs: number[] = []
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    mask(text)
    runs.push(performance.now() - start)
  }
  return median(runs)
}

/** 10k and 40k characters of the piece: linear is about 4x, quadratic about 16x. */
export function linearity(mask: Masker, piece: string): string | undefined {
  const small = piece.repeat(Math.ceil(10_000 / piece.length))
  const big = piece.repeat(Math.ceil(40_000 / piece.length))
  mask(small)
  const ts = timed(mask, small)
  const tb = timed(mask, big)
  // Under 30 ms for 40k characters is too fast to be quadratic at this size, and too fast to time.
  if (tb < 30) return undefined
  const ratio = tb / Math.max(ts, 0.5)
  return ratio < 8 ? undefined : `4x the input took ${ratio.toFixed(1)}x the time (${tb.toFixed(0)} ms for ${big.length} characters)`
}

export type Outcome = { holds: true } | { holds: false; counterexample: unknown; why: string; seed: number }

/** Run the check's property against a masker with a fixed seed. */
export function run(check: Check, mask: Masker, numRuns: number, seed = 20261209): Outcome {
  const arb = check.arb as fc.Arbitrary<unknown>
  const result = fc.check(fc.property(arb, input => violation(check, mask, input) === undefined), { numRuns, seed })
  if (!result.failed) return { holds: true }
  const counterexample = result.counterexample?.[0]
  return { holds: false, counterexample, why: violation(check, mask, counterexample) ?? '(not reproduced)', seed }
}
