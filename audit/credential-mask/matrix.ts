// Every recorded masker defect, judged on every shipped version: the original repro and the property.
// Usage: bun run audit/credential-mask/matrix.ts [numRuns]   (writes audit/credential-mask/matrix.json)
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BUGS } from '../../tests/credential-mask/history'
import { run } from '../../tests/credential-mask/judge'
import { versions } from '../../tests/credential-mask/versions'

const numRuns = Number(process.argv[2] ?? 300)
const all = await versions()
const rows = []
for (const bug of BUGS) {
  const cells = all.map(version => {
    const examples = bug.examples.filter(([input, expected]) => version.mask(input) === expected).length
    const property = run(bug.check, version.mask, bug.check.kind === 'linear' ? 3 : numRuns)
    return { version: version.name, examplesPassed: `${examples}/${bug.examples.length}`, property }
  })
  const before = cells[bug.fixedIn - 1]
  const head = cells[cells.length - 1]
  rows.push({ id: bug.id, fixedIn: `v${bug.fixedIn}`, commit: bug.commit, summary: bug.summary, cells })
  const mark = (cell: typeof head) => `${cell?.property.holds ? 'P' : 'F'}${cell?.examplesPassed}`
  console.log(`${bug.id} fixed v${bug.fixedIn}  ${cells.map(mark).join(' ')}   before:${before?.property.holds ? 'NOT DETECTED' : 'detected'} head:${head?.property.holds ? 'holds' : 'FAILS'}`)
}
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'matrix.json'), `${JSON.stringify({ numRuns, seed: 20261209, versions: all.map(v => ({ name: v.name, commit: v.commit })), rows }, null, 2)}\n`)
