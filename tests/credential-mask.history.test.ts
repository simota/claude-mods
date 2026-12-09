// Each recorded masker defect, as a property: it finds the defect in the version that had it and
// holds now. The versions are the shipped code (tests/fixtures/mask-history, checked against git
// by its MANIFEST); see audit/credential-mask/REPORT.md for the population and how it was found.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { BUGS } from './credential-mask/history'
import { run } from './credential-mask/judge'
import { manifest, sha256, versions } from './credential-mask/versions'

const all = await versions()
const head = all[all.length - 1]!
const RUNS = 300

describe('masker history fixtures', () => {
  test('every fixture is byte-identical to what MANIFEST recorded from git', () => {
    for (const entry of manifest()) {
      const bytes = readFileSync(join(import.meta.dir, 'fixtures/mask-history', `${entry.version}.ts`))
      expect({ version: entry.version, sha256: sha256(bytes) }).toEqual({ version: entry.version, sha256: entry.sha256 })
    }
  })

  test('the catalogue names each defect once, in the order the fixes shipped', () => {
    const ids = BUGS.map(bug => bug.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(BUGS.map(bug => bug.fixedIn)).toEqual([...BUGS.map(bug => bug.fixedIn)].sort((a, b) => a - b))
  })
})

for (const bug of BUGS) {
  const before = all[bug.fixedIn - 1]!
  describe(`${bug.id} (${bug.commit}): ${bug.summary}`, () => {
    if (bug.examples.length > 0) {
      test(`the original repro fails on ${before.name} and passes now`, () => {
        expect(bug.examples.some(([input, expected]) => before.mask(input) !== expected)).toBe(true)
        for (const [input, expected] of bug.examples) expect(head.mask(input)).toBe(expected)
      })
    }

    const runs = bug.check.kind === 'linear' ? 3 : RUNS
    test(`the property finds the defect in ${before.name}`, () => {
      const outcome = run(bug.check, before.mask, runs)
      expect(outcome.holds).toBe(false)
    }, 60_000)

    test('the property holds now', () => {
      const outcome = run(bug.check, head.mask, runs)
      if (!outcome.holds) throw new Error(`${bug.id}: ${outcome.why}\ninput: ${JSON.stringify(outcome.counterexample)} (seed ${outcome.seed})`)
    }, 60_000)
  })
}
