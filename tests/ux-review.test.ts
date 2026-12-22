import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { SCHEMA } from '../mods/ux-review/hooks/reviewers'

test('the schema file codex and agy read is the schema claude takes inline', () => {
  expect(JSON.parse(readFileSync(new URL('../mods/ux-review/hooks/schema.json', import.meta.url), 'utf8'))).toEqual(SCHEMA)
})
