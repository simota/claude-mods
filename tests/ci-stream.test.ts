import { expect, test } from 'bun:test'
import { lineSplitter, logReader } from '../mods/ci-rehearsal/hooks/runthrough'

const summary = { ok: true, jobs: [{ job: 'CI / test', result: 'success' }], secs: 1 }

test('a complete CI summary at EOF is read once at every chunk boundary, with or without newline', () => {
  for (const ending of ['', '\n', '\r\n']) {
    const output = `${JSON.stringify(summary)}${ending}`
    for (let boundary = 0; boundary <= output.length; boundary++) {
      const split = lineSplitter()
      const log = logReader()
      const lines = [...split(output.slice(0, boundary)), ...split(output.slice(boundary)), ...split.flush()]
      expect(lines).toHaveLength(1)
      for (const line of lines) log.read(line)
      expect(log.summary()).toEqual(summary)
      expect(split.flush()).toEqual([])
    }
  }
})

test('an incomplete EOF JSON record is not a successful CI summary', () => {
  const split = lineSplitter()
  const log = logReader()
  expect(() => {
    for (const line of [...split(JSON.stringify(summary).slice(0, -1)), ...split.flush()]) log.read(line)
  }).toThrow(/JSON/)
  expect(log.summary()).toBeUndefined()
})

test('a malformed final record cannot reuse an earlier successful CI summary', () => {
  const split = lineSplitter()
  const log = logReader()
  for (const line of split(`${JSON.stringify(summary)}\n`)) log.read(line)
  const final = '{"ok": false, "jobs": ['
  expect(() => {
    for (const line of [...split(final), ...split.flush()]) log.read(line)
  }).toThrow(/JSON/)
  expect(log.summary()).toBeUndefined()
})
