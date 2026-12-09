// The invariants' larger runs: the model proof, the exhaustive word check at n characters on every
// shipped version, and the leak counts in and out of the contract on the same seeded lines.
// Usage: bun run audit/credential-mask/invariants.ts [n=6] [lines=20000]   (writes invariants.json)
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import fc from 'fast-check'

import { LEAK, mixedLine, strayLine } from '../../tests/credential-mask/arbitraries'
import { versions } from '../../tests/credential-mask/versions'
import { checkWords, MUTANTS, proveModel } from '../../tests/credential-mask/word'

const n = Number(process.argv[2] ?? 6)
const lines = Number(process.argv[3] ?? 20_000)
const seed = 20261209
const all = (await versions()).filter(v => v.name !== 'v0') // v0 is exampleOf, not a full masker
const proof = { model: proveModel(), mutants: Object.fromEntries(Object.entries(MUTANTS).map(([k, m]) => [k, proveModel(m)])) }
console.log('proof', JSON.stringify(proof))
const words = all.map(v => {
  const r = checkWords(v.mask, n, 2)
  console.log(`words n=${n} ${v.name}: in-contract ${r.inContract}, mismatches ${r.mismatchCount}; stray ${r.stray}, blind-word leaks ${r.strayLeakCount}`)
  return { version: v.name, ...r }
})
const sample = (arb: unknown) => fc.sample(arb as fc.Arbitrary<string>, { numRuns: lines, seed })
const contract = sample(mixedLine)
const stray = sample(strayLine)
const rates = all.map(v => {
  const row = { version: v.name, contract: contract.filter(t => v.mask(t).includes(LEAK)).length, stray: stray.filter(t => v.mask(t).includes(LEAK)).length, of: lines }
  console.log(`lines ${v.name}: contract leaks ${row.contract}/${lines}, stray-quote leaks ${row.stray}/${lines}`)
  return row
})
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'invariants.json'), `${JSON.stringify({ n, lines, seed, proof, words, rates }, null, 2)}\n`)
