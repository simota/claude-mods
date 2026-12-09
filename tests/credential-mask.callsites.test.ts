// Masking where it is applied: journey-trace's own masker (operation sequences through every version
// of journey.ts) and browser-cam's pane. Each recorded fix is a property that finds the defect in the
// version before the fix and holds now. See audit/credential-mask/REPORT.md.
import { describe, expect, test } from 'bun:test'
import fc from 'fast-check'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import * as old from './fixtures/browser-cam-history/c0'
import * as now from '../mods/browser-cam/hooks/cam'
import { LEAK, tokenShape, urlUserinfo, queryParam } from './credential-mask/arbitraries'
import { JOURNEY_BUGS, JOURNEY_FIXTURES, journeyManifest, journeyVersions, journeyViolation } from './credential-mask/journey'
import { sha256 } from './credential-mask/versions'

const SEED = 20261209
const RUNS = 300
const journeys = await journeyVersions()
const headJourney = journeys[journeys.length - 1]!

describe('journey-trace history fixtures', () => {
  test('every fixture is byte-identical to what MANIFEST recorded from git', () => {
    for (const entry of journeyManifest()) {
      expect(sha256(readFileSync(join(JOURNEY_FIXTURES, `${entry.version}.ts`)))).toBe(entry.sha256)
    }
  })
})

for (const bug of JOURNEY_BUGS) {
  const before = journeys[bug.fixedIn - 1]!
  describe(`${bug.id} (${bug.commit}): ${bug.summary}`, () => {
    test(`the property finds the defect in ${before.name}`, () => {
      const result = fc.check(fc.property(bug.arb, s => journeyViolation(before, s) === undefined), { numRuns: RUNS, seed: SEED })
      expect(result.failed).toBe(true)
    })
    test('the property holds now', () => {
      const result = fc.check(fc.property(bug.arb, s => journeyViolation(headJourney, s) === undefined), { numRuns: RUNS, seed: SEED })
      if (result.failed) throw new Error(`${bug.id}: ${journeyViolation(headJourney, result.counterexample![0])}\n${JSON.stringify(result.counterexample)}`)
    })
  })
}

// ---- browser-cam (ae5ef65): the pane listed typed text and URLs as they were -------------------

type Cam = { summarize: (input: Record<string, unknown>) => string; nextPage: (old: { url?: string }, seen: { url?: string }) => { url?: string } }
const camBefore = old as Cam
const camNow = now as Cam

const typed = fc.tuple(fc.constantFrom('type', 'form_input'), fc.string({ maxLength: 12 }), fc.string({ maxLength: 12 }))
  .map(([action, a, b]) => ({ action, ...(action === 'type' ? { text: `${a}${LEAK}${b}` } : { ref: 'ref_3', value: `${a}${LEAK}${b}` }) }))
/** URLs as the browser tools give them: userinfo, secret query parameters, known token shapes. */
const secretUrl = fc.oneof(
  urlUserinfo.filter(text => text.startsWith('git clone ')).map(text => text.replace(/^git clone ["']?/, '').replace(/["']? next=VISIBLE$/, '')),
  queryParam.filter(text => text.startsWith('curl "')).map(text => text.replace(/^curl "/, '').replace(/" next=VISIBLE$/, '')),
  tokenShape.filter(text => text.startsWith('git push ')).map(text => text.replace(/^git push /, '').replace(/ next=VISIBLE$/, '')),
)

const CAM_BUGS = [
  {
    id: 'B01', summary: 'Text typed or filled (a password the screenshot shows as dots) was listed as typed.',
    holds: (cam: Cam) => fc.check(fc.property(typed, input => !cam.summarize(input).includes(LEAK)), { numRuns: RUNS, seed: SEED }),
  },
  {
    id: 'B02', summary: "A URL's userinfo, secret parameters and token were listed in the action and kept on the page line.",
    holds: (cam: Cam) => fc.check(fc.property(secretUrl, url => !cam.summarize({ action: 'navigate', url }).includes(LEAK) && !(cam.nextPage({}, { url }).url ?? '').includes(LEAK)), { numRuns: RUNS, seed: SEED }),
  },
  {
    id: 'B03', summary: 'A find query carrying a credential was listed as typed.',
    holds: (cam: Cam) => fc.check(fc.property(tokenShape, query => !cam.summarize({ action: 'find', query }).includes(LEAK)), { numRuns: RUNS, seed: SEED }),
  },
]

for (const bug of CAM_BUGS) {
  describe(`${bug.id} (ae5ef65): ${bug.summary}`, () => {
    test(`the property finds the defect in ${'c0'} (the pane before ae5ef65)`, () => {
      expect(bug.holds(camBefore).failed).toBe(true)
    })
    test('the property holds now', () => {
      const result = bug.holds(camNow)
      if (result.failed) throw new Error(`${bug.id}: ${JSON.stringify(result.counterexample)}`)
    })
  })
}

test('browser-cam fixture is byte-identical to what MANIFEST recorded from git', () => {
  const [, , , hash] = readFileSync(join(import.meta.dir, 'fixtures/browser-cam-history/MANIFEST'), 'utf8').trim().split(' ')
  expect(sha256(readFileSync(join(import.meta.dir, 'fixtures/browser-cam-history/c0.ts')))).toBe(hash ?? '')
})
