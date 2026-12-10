import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { check, importsOf } from '../scripts/check-boundaries'

const repo = resolve(import.meta.dir, '..')
const scratch = mkdtempSync(join(tmpdir(), 'claude-mods-tooling-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function tree(name: string, files: Record<string, string>): string {
  const root = join(scratch, name)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

function run(argv: string[], cwd: string) {
  const result = Bun.spawnSync(argv, { cwd, stdout: 'pipe', stderr: 'pipe', env: process.env })
  return { exitCode: result.exitCode, output: `${result.stdout.toString()}${result.stderr.toString()}` }
}

describe('check-boundaries', () => {
  test('the repository has no violation', () => {
    expect(check(repo)).toEqual([])
  })

  test('reads imports from code, not from strings, templates, regexes or comments', () => {
    const source = [
      "import a from 'claude-code'",
      'import type { B } from "../types"',
      "const s = 'import z from \\'../../x\\''",
      "const t = `import { test } from '@playwright/test' ${f('k')}`",
      "// import y from '../../y'",
      "const r = /from '..\\/..\\/w'/",
      "await import('./lazy')",
      "export * from './again'",
    ].join('\n')
    expect(importsOf(source)).toEqual(['claude-code', '../types', './lazy', './again'])
  })

  test('flags every kind of violation', () => {
    const root = tree('violations', {
      'mods/a/hooks/register.ts': "import { x } from '../../b/hooks/x'\nimport { y } from '../../../scripts/check'\nimport z from 'lodash'\n",
      'mods/a/tests/a.test.ts': "test.skip('t', () => {})\nit.only('u', () => {})\nxit('v', () => {})\n// @ts-ignore\nconst n: number = 'x'\n",
      'mods/b/hooks/x.ts': 'export const x = 1\n',
      'mods/a/agy/.agents/agents/a/agent.md': '---\nname: a\ntools:\n    - read_file\n    - run_command\n---\nbody\n',
      'mods/c/agy/.agents/agents/c/agent.md': '---\nname: c\n---\nno tools list\n',
      'tests/t.test.ts': "describe.todo('later')\n/* @ts-nocheck */\n",
    })
    const found = check(root).map(v => `${v.rule} ${v.file}`)
    expect(found).toEqual(expect.arrayContaining([
      'mod-import mods/a/hooks/register.ts',
      'agent-tools mods/a/agy/.agents/agents/a/agent.md',
      'agent-tools mods/c/agy/.agents/agents/c/agent.md',
      'disabled-check mods/a/tests/a.test.ts:1',
      'disabled-check mods/a/tests/a.test.ts:2',
      'disabled-check mods/a/tests/a.test.ts:3',
      'disabled-check mods/a/tests/a.test.ts',
      'disabled-check tests/t.test.ts:1',
      'disabled-check tests/t.test.ts',
    ]))
    expect(check(root).filter(v => v.rule === 'mod-import')).toHaveLength(3)
  })

  test('accepts what only looks like a violation', () => {
    const root = tree('lookalikes', {
      'mods/a/hooks/register.ts': "import { x } from './x'\nimport type { T } from '../types'\nconst e = `import { test } from '@playwright/test'`\nconst rule = 'it.skip( and @ts-ignore are weakening'\n// mentions @ts-ignore mid-comment\n",
      'mods/a/hooks/x.ts': 'export const x = 1\n',
      'mods/a/types/index.d.ts': 'export type T = 1\n',
      'mods/a/tests/a.test.ts': "expect(kinds('a.test.ts', \"it.skip('works'\")).toEqual(['skipped'])\n",
    })
    expect(check(root)).toEqual([])
  })
})

describe('check-boundaries references', () => {
  const base = {
    'package.json': JSON.stringify({ scripts: { check: 'x' } }),
    'scripts/real.ts': '// Run with bun run check, or bun run scripts/real.ts; see tests/t.test.ts.\n',
    'tests/t.test.ts': "// fixtures live in tests/fixtures/\nconst s = 'mods/gone/x.ts and bun run nothing in a string'\n",
    'tests/fixtures/old.ts': '// mentions scripts/removed.sh from history, kept byte-for-byte\n',
    'mods/a/hooks/x.ts': '// Users run `bun run typecheck` in their own projects. Owner: mods/a/hooks/x.ts\n',
    '.github/workflows/w.yml': 'jobs:\n  b:\n    steps:\n      - working-directory: site\n        run: bun run scripts/build.ts\n',
    'site/scripts/build.ts': 'export {}\n',
    'README.md': '[docs](scripts/real.ts) and [site](https://example.com) and [top](#top). Run `bun run check`.\n',
  }

  test('accepts existing paths and scripts, and ignores strings, fixtures and user commands in mods', () => {
    expect(check(tree('references-ok', base)).filter(v => v.rule === 'reference')).toEqual([])
  })

  test('flags a missing path, link or bun run target', () => {
    const root = tree('references-broken', {
      ...base,
      'scripts/real.ts': '// See audit/report.md; run bun run verify.\n',
      'README.md': '[gone](docs/gone.md)\n',
    })
    expect(check(root).filter(v => v.rule === 'reference').map(v => `${v.file} ${v.detail.split(' ')[0]}`)).toEqual([
      "scripts/real.ts 'audit/report.md'",
      "scripts/real.ts 'bun",
      'README.md link',
    ])
  })
})

describe('check-copies', () => {
  const files = readFileSync(join(repo, 'scripts/check-copies.sh'), 'utf8').match(/mods\/[\w-]+\/(?:hooks|tests)\/[\w.-]+\.ts/g) ?? []
  const copy = (name: string) => {
    const root = join(scratch, name)
    mkdirSync(join(root, 'scripts'), { recursive: true })
    cpSync(join(repo, 'scripts/check-copies.sh'), join(root, 'scripts/check-copies.sh'))
    for (const file of new Set(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      cpSync(join(repo, file), join(root, file))
    }
    return root
  }

  test('passes on identical copies', () => {
    expect(run(['sh', 'scripts/check-copies.sh'], copy('copies-same')).exitCode).toBe(0)
  })

  test('names the owner and every copy when a copy diverges or is missing', () => {
    const root = copy('copies-diverged')
    writeFileSync(join(root, 'mods/handoff/hooks/mask.ts'), '// edited only here\n', { flag: 'a' })
    rmSync(join(root, 'mods/loopback/hooks/store.ts'))
    const result = run(['sh', 'scripts/check-copies.sh'], root)
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain('mods/handoff/hooks/mask.ts differs from its owner mods/zukan/hooks/mask.ts')
    expect(result.output).toContain('mods/side-effect-ledger/hooks/mask.ts mods/artifact-shelf/hooks/mask.ts')
    expect(result.output).toContain('mods/loopback/hooks/store.ts (a copy of mods/rule-promote/hooks/store.ts) is missing')
  })
})

describe('check.ts', () => {
  const staged = (name: string, mods: string[]) => {
    const root = join(scratch, name)
    mkdirSync(join(root, 'scripts'), { recursive: true })
    mkdirSync(join(root, 'mods'))
    cpSync(join(repo, 'scripts/check.ts'), join(root, 'scripts/check.ts'))
    for (const file of ['package.json', '.bun-version']) cpSync(join(repo, file), join(root, file))
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'))
    for (const mod of mods) cpSync(join(repo, 'mods', mod), join(root, 'mods', mod), { recursive: true })
    return root
  }

  test('stops before checking when Bun differs from .bun-version', () => {
    const root = staged('preflight', [])
    writeFileSync(join(root, '.bun-version'), '0.0.1\n')
    const result = run([process.execPath, 'scripts/check.ts', 'validate'], root)
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain('Toolchain preflight failed')
    expect(result.output).toContain('.bun-version pins 0.0.1')
  })

  test('a dependency contract change that breaks a consumer fails its types check', () => {
    const root = staged('dependency-types', ['handoff', 'todo-agent', 'side-effect-ledger', 'done-gate', 'kachi'])
    const passing = run([process.execPath, 'scripts/check.ts', 'validate', 'handoff'], root)
    expect(passing.output).toContain('PASS types/handoff')
    expect(passing.exitCode).toBe(0)
    const contract = join(root, 'mods/done-gate/types/index.d.ts')
    writeFileSync(contract, readFileSync(contract, 'utf8').replace('isFlagged: boolean', 'isFlagged: string'))
    const failing = run([process.execPath, 'scripts/check.ts', 'validate', 'handoff'], root)
    expect(failing.exitCode).toBe(1)
    expect(failing.output).toContain('FAIL types/handoff')
    expect(failing.output).toContain('TS2322')
  }, 120_000)
})
