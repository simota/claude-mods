// Invariants the masker never wrote down, each proved (over a model), checked (bounded, exhaustive or
// property-based with a fixed seed) or recorded with its counterexample. The evidence class of each
// is in audit/credential-mask/REPORT.md; a check here never stands in for a proof it is not.
import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'

import { exampleOf } from '../mods/sandbox-lens/hooks/parse'
import { maskedOf } from '../mods/zukan/hooks/mask'
import { anyCredential, LEAK, mixedLine, publicArg, strayLine, SUFFIX } from './credential-mask/arbitraries'
import { linearity } from './credential-mask/judge'
import { versions } from './credential-mask/versions'
import { checkWords, MUTANTS, proveModel } from './credential-mask/word'

const SEED = 20261209
const all = await versions()
const byName = (name: string) => all.find(v => v.name === name)!

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The output is the input with some spans replaced by ***; the only text ever added is the quote
 * that closes an unfinished JSON string or a quoted argument right after a ***. */
function isRedactionOf(out: string, input: string): boolean {
  const pieces = out.split(/\*\*\*(["']?)/)
  let pattern = esc(pieces[0] ?? '')
  for (let i = 1; i < pieces.length; i += 2) pattern += `[\\s\\S]*?${pieces[i] === '' ? '' : `${esc(pieces[i]!)}?`}${esc(pieces[i + 1] ?? '')}`
  return new RegExp(`^${pattern}$`).test(input)
}

const noisy = fc.string({ unit: fc.constantFrom('a', 'Q', ' ', '"', "'", '\\', '=', ':', '-', ';', 'token', 'TOKEN=', '-H ', '-u me:', 'Authorization: ', 'Bearer ', '://', '@', 'eyJ', 'sk-', '{"password":', '***'), maxLength: 30 })

describe('I1 where a word-mode value ends (the scanner every NAME=, --option, -u and Authorization value uses)', () => {
  test('proof over the model: the scanner and the POSIX shell word agree for inputs of every length', () => {
    const proof = proveModel()
    expect(proof).toEqual({ pairs: 8, holds: true })
  })

  test('the proof can fail: two mutated scanners are refuted with their shortest counterexample', () => {
    expect(proveModel(MUTANTS.blankEndsDouble)).toMatchObject({ holds: false, counterexample: ['double', 'blank'] })
    expect(proveModel(MUTANTS.escapeInSingle)).toMatchObject({ holds: false, counterexample: ['single', 'backslash', 'single'] })
  })

  test('bounded, exhaustive: the code agrees with the shell word on every value up to 4 characters in 5 contexts', () => {
    const report = checkWords(maskedOf, 4)
    expect(report.inContract).toBe(11_280)
    expect(report.mismatches).toEqual([])
    // Outside the contract: no secret in the quote-blind word survives a stray quote.
    expect(report.strayLeaks).toEqual([])
  })

  test('the same check finds the defect the shell-word fix (4ef2ec7) removed', () => {
    expect(checkWords(byName('v5').mask, 4).mismatchCount).toBeGreaterThan(0)
    expect(checkWords(byName('v6').mask, 4).mismatchCount).toBe(0)
  })
})

describe('I2 masking only removes text', () => {
  test('the output is the input with spans replaced by *** (and a closing quote restored)', () => {
    const lines = fc.oneof(anyCredential, mixedLine, strayLine, noisy) as fc.Arbitrary<string>
    fc.assert(fc.property(lines, text => isRedactionOf(maskedOf(text), text)), { numRuns: 3000, seed: SEED })
  })
})

describe('I3 public text is left alone', () => {
  test('a line of public words comes back unchanged', () => {
    const line = fc.array(publicArg, { minLength: 1, maxLength: 6 }).map(words => words.join(' '))
    fc.assert(fc.property(line, text => maskedOf(text) === text), { numRuns: 3000, seed: SEED })
  })
})

describe('I4 masking twice is masking once', () => {
  test('within the contract (balanced quoting) masking is idempotent', () => {
    fc.assert(fc.property(fc.oneof(anyCredential, mixedLine) as fc.Arbitrary<string>, text => maskedOf(maskedOf(text)) === maskedOf(text)), { numRuns: 3000, seed: SEED })
  })

  test('counterexample, outside the contract: after a stray quote a second pass masks more public text (never less secret)', () => {
    const text = `can't curl -H "X-API-Key: ${LEAK} ${LEAK}" next=VISIBLE && git clone https://${LEAK}@x.io/p next=VISIBLE`
    const once = maskedOf(text)
    expect(once).toBe(`can't curl -H "X-API-Key: ***" next=VISIBLE && git clone https://***@x.io/p next=VISIBLE`)
    expect(maskedOf(once)).toBe(`can't curl -H "X-API-Key: ***`)
    expect(maskedOf(once)).not.toContain(LEAK)
  })
})

describe('I5 time is linear in the input', () => {
  test('any short mix of the characters prefixes and values are made of, repeated to 40k characters, scales linearly', () => {
    const piece = fc.array(fc.constantFrom('a', '-', '=', '"', "'", '\\', ' ', ':', '@', 'eyJ', 'sk-', 'token=', '://', '-H ', 'Authorization: ', 'docker ', '{"a":"', 'AIza'), { minLength: 1, maxLength: 6 }).map(parts => parts.join(''))
    fc.assert(fc.property(piece, p => linearity(maskedOf, p) === undefined), { numRuns: 25, seed: SEED })
  }, 120_000)
})

describe('I6 every place that masks a command example masks it the same way', () => {
  test('sandbox-lens examples are the shared masker, spaces collapsed, cut at 80', () => {
    fc.assert(fc.property(fc.oneof(anyCredential, mixedLine, strayLine, noisy) as fc.Arbitrary<string>, command => {
      const masked = maskedOf(command).replace(/ {2,}/g, ' ')
      return exampleOf(command) === (masked.length > 80 ? `${masked.slice(0, 80)}…` : masked)
    }), { numRuns: 2000, seed: SEED })
  })
})

describe('I7 no secret in a documented form survives (the contract)', () => {
  test('no leak, and the public text after each credential survives, on 5000 mixed lines', () => {
    fc.assert(fc.property(mixedLine as fc.Arbitrary<string>, text => {
      const out = maskedOf(text)
      return !out.includes(LEAK) && (!text.endsWith(SUFFIX) || out.endsWith(SUFFIX))
    }), { numRuns: 5000, seed: SEED })
  })

  test('counterexamples remain outside it: after a stray quote some lines still leak, fewer than before this change', () => {
    const inputs = fc.sample(strayLine as fc.Arbitrary<string>, { numRuns: 4000, seed: SEED })
    const leaks = (mask: (t: string) => string) => inputs.filter(t => mask(t).includes(LEAK)).length
    const before = leaks(byName('v6').mask)
    const now = leaks(maskedOf)
    expect(now).toBeGreaterThan(0)
    expect(now).toBeLessThan(before)
  })
})

describe('I8 a fix never masks less than the version before it', () => {
  // Codex review of this change: `(?![\w-])` dropped keys v6 masked (AIza… followed by -backup.txt).
  // Known key shapes, any body, then any text after: HEAD leaks nothing that v6 masked.
  const body = (n: number) => fc.string({ unit: fc.constantFrom('a', 'Q', '1', '-', '_'), minLength: n, maxLength: n })
  const key = fc.oneof(
    body(35).map(b => `AIza${b}`),
    body(20).map(b => `glpat-${b}`),
    fc.string({ unit: fc.constantFrom('a', 'Q', '1'), minLength: 36, maxLength: 36 }).map(b => `npm_${b}`),
    body(20).map(b => `sk-ant-${b}`),
    fc.string({ unit: fc.constantFrom('a', 'Q', '1'), minLength: 12, maxLength: 20 }).map(b => `ghp_${b}`),
  )
  const after = fc.constantFrom('', ' next', '-backup.txt', '-', '-x', 'x', '.txt', '_y', ':1', '/p', '"')
  test('on known key shapes followed by any text', () => {
    const v6 = byName('v6').mask
    fc.assert(fc.property(fc.constantFrom('', 'echo ', 'fatal: '), key, after, (lead, k, tail) => {
      const text = `${lead}${k}${tail}`
      return v6(text).includes(LEAK) || !maskedOf(text).includes(LEAK)
    }), { numRuns: 5000, seed: SEED })
  })
})
