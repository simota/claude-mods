import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { check, importsOf } from '../scripts/check-boundaries'
import { GROUPS, checkCopies, syncCopies } from '../scripts/copies'
import { baseOf, bump, unraised } from '../scripts/versions'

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
    'tests/history.ts': '// The old record: `git show 6469373:audit/report.md`.\n',
    'mods/a/hooks/x.ts': '// Users run `bun run typecheck` in their own projects. Owner: mods/a/hooks/x.ts\n',
    '.github/workflows/w.yml': 'jobs:\n  b:\n    steps:\n      - working-directory: site\n        run: bun run scripts/build.ts\n      - with:\n          path: site/dist\n',
    'site/.gitignore': 'dist/\n',
    'site/scripts/build.ts': 'export {}\n',
    'README.md': '[docs](scripts/real.ts) and [site](https://example.com) and [top](#top). Run `bun run check`.\n',
    '.genius/decisions/a.md': 'See [b](b.md) and [the readme](../../README.md).\n',
    '.genius/decisions/b.md': 'b\n',
  }

  test('accepts existing paths and scripts, and ignores strings, fixtures and user commands in mods', () => {
    expect(check(tree('references-ok', base)).filter(v => v.rule === 'reference')).toEqual([])
  })

  test('flags a missing path, link or bun run target', () => {
    const root = tree('references-broken', {
      ...base,
      'scripts/real.ts': '// See audit/report.md; run bun run verify.\n',
      'README.md': '[gone](docs/gone.md)\n',
      'site/.gitignore': 'cache/\n',
    })
    expect(check(root).filter(v => v.rule === 'reference').map(v => `${v.file} ${v.detail.split(' ')[0]}`)).toEqual([
      "scripts/real.ts 'audit/report.md'",
      "scripts/real.ts 'bun",
      "README.md link",
      ".github/workflows/w.yml 'site/dist'",
    ])
  })
})

describe('copies', () => {
  const copy = (name: string) => {
    const root = join(scratch, name)
    for (const file of GROUPS.flat()) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      cpSync(join(repo, file), join(root, file))
    }
    // The scratch directory may sit inside this checkout (check.ts points TMPDIR into .cache): git must never climb out of it.
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stderr: 'pipe', env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch } })
      if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
    }
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'start')
    return root
  }
  const [shell, zukanShell, hitShell, kachiShell] = GROUPS[0]!
  const store = GROUPS[5]!

  test('the repository passes', () => {
    expect(checkCopies(repo)).toEqual({ ok: true, lines: [] })
  })

  test('names the group and the command when a file diverges or is missing', () => {
    const root = copy('copies-diverged')
    writeFileSync(join(root, 'mods/rule-promote/hooks/mask.ts'), '// edited only here\n', { flag: 'a' })
    rmSync(join(root, store[2]!))
    const { ok, lines } = checkCopies(root)
    expect(ok).toBe(false)
    expect(lines.join('\n')).toContain(`its files differ (group: ${GROUPS[2]!.join(' ')})`)
    expect(lines.join('\n')).toContain(`${store[2]} is missing`)
    expect(lines.at(-1)).toContain('bun run sync:copies')
  })

  test('sync copies the one edited file, owner or not, over its group and restores a missing copy', () => {
    const root = copy('copies-sync')
    writeFileSync(join(root, hitShell!), '// edited in a copy\n', { flag: 'a' })
    rmSync(join(root, store[2]!))
    const { ok } = syncCopies(root)
    expect(ok).toBe(true)
    for (const file of [shell, zukanShell, kachiShell]) expect(readFileSync(join(root, file!), 'utf8')).toBe(readFileSync(join(root, hitShell!), 'utf8'))
    expect(readFileSync(join(root, store[2]!), 'utf8')).toBe(readFileSync(join(repo, store[0]!), 'utf8'))
    expect(checkCopies(root).ok).toBe(true)
  })

  test('sync overwrites nothing in a group edited two different ways', () => {
    const root = copy('copies-conflict')
    writeFileSync(join(root, shell!), '// one edit\n', { flag: 'a' })
    writeFileSync(join(root, kachiShell!), '// another edit\n', { flag: 'a' })
    const before = [shell, zukanShell, hitShell, kachiShell].map(file => readFileSync(join(root, file!), 'utf8'))
    const { ok, lines } = syncCopies(root)
    expect(ok).toBe(false)
    expect(lines.join('\n')).toContain(`edited differently: ${shell}, ${kachiShell}`)
    expect([shell, zukanShell, hitShell, kachiShell].map(file => readFileSync(join(root, file!), 'utf8'))).toEqual(before)
  })

  test('before a commit, a second edit syncs over the copies of the first; two new edits still do not', () => {
    const root = copy('copies-again')
    const text = (file: string) => readFileSync(join(root, file), 'utf8')
    writeFileSync(join(root, hitShell!), '// first\n', { flag: 'a' })
    expect(syncCopies(root).ok).toBe(true)
    writeFileSync(join(root, zukanShell!), '// second\n', { flag: 'a' })
    expect(syncCopies(root).ok).toBe(true)
    for (const file of GROUPS[0]!) expect(text(file)).toEndWith('// first\n// second\n')
    writeFileSync(join(root, shell!), '// one\n', { flag: 'a' })
    writeFileSync(join(root, kachiShell!), '// another\n', { flag: 'a' })
    expect(syncCopies(root).lines.join('\n')).toContain(`edited differently: ${shell}, ${kachiShell}`)
    expect(text(hitShell!)).toEndWith('// second\n')
  })

  test('a copy written again after a sync is an edit of its own, though it holds what that sync left', () => {
    for (const group of [GROUPS[0]!, GROUPS.find(one => one.length === 2)!]) {
      const root = copy(`copies-restored-${group.length}`)
      const [first, second] = [join(root, group[0]!), join(root, group[1]!)]
      const original = readFileSync(first, 'utf8')
      writeFileSync(first, `${original}// X\n`)
      expect(syncCopies(root).ok).toBe(true)
      for (const file of group) writeFileSync(join(root, file), original)
      // A file system may keep coarse times; a later write is later on any of them.
      Bun.sleepSync(20)
      writeFileSync(first, `${original}// X\n`)
      writeFileSync(second, `${original}// Y\n`)
      expect(syncCopies(root).lines.join('\n')).toContain('edited differently')
      expect(readFileSync(first, 'utf8')).toEndWith('// X\n')
      expect(readFileSync(second, 'utf8')).toEndWith('// Y\n')
    }
  })

  const reviews = GROUPS.find(group => group[0] === 'mods/bug-review/hooks/register.tsx')!

  test('a review mod\u2019s copy keeps the names of its own mod, and sync writes each its own', () => {
    const root = copy('copies-named')
    const [bug, perf, ux] = reviews.map(file => join(root, file))
    writeFileSync(perf!, `${readFileSync(perf!, 'utf8')}const edited = ['perf-review', 'perf-diff']\n`)
    expect(checkCopies(root).ok).toBe(false)
    expect(syncCopies(root).ok).toBe(true)
    expect(checkCopies(root)).toEqual({ ok: true, lines: [] })
    for (const [file, own] of [[bug, 'bug'], [perf, 'perf'], [ux, 'ux']] as const) {
      const text = readFileSync(file!, 'utf8')
      expect(text).toContain(`plugin: '${own}-review'`)
      expect(text.split('\n').at(-2)).toBe(`const edited = ['${own}-review', '${own}-diff']`)
    }
  })

  test('a copy that names another mod, as a paste does, is a difference', () => {
    const root = copy('copies-pasted')
    cpSync(join(root, reviews[0]!), join(root, reviews[1]!))
    expect(checkCopies(root).lines.join('\n')).toContain('its files differ')
  })

  test('check runs the copy check', () => {
    expect(readFileSync(join(repo, 'scripts/check.ts'), 'utf8')).toContain("'scripts/copies.ts'")
  })
})

describe('versions', () => {
  const manifest = (version: string) => `{\n  "name": "a",\n  "version": "${version}"\n}\n`
  const start = (name: string) => {
    const root = tree(name, {
      'mods/a/.claude-plugin/plugin.json': manifest('0.1.9'),
      'mods/a/hooks/register.ts': 'export {}\n',
      'mods/a/tests/a.test.ts': 'export {}\n',
      'mods/b/.claude-plugin/plugin.json': manifest('1.0.0').replace('"a"', '"b"'),
      'mods/b/hooks/register.ts': 'export {}\n',
    })
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stderr: 'pipe', env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch } })
      if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
    }
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'start')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const base = baseOf(root)!
    return { root, git, mods: () => unraised(root, base).map(one => one.mod), base, write: (path: string, text: string) => writeFileSync(join(root, path), text) }
  }

  test('a shipped file changed, added or deleted, committed or not, asks for a higher version', () => {
    for (const change of ['edit', 'add', 'delete', 'commit']) {
      const at = start(`versions-${change}`)
      expect(at.mods()).toEqual([])
      if (change === 'delete') rmSync(join(at.root, 'mods/a/hooks/register.ts'))
      else at.write(`mods/a/hooks/${change === 'add' ? 'new' : 'register'}.ts`, 'export const a = 1\n')
      if (change === 'commit') at.git('commit', '-qam', 'edit')
      expect([change, ...at.mods()]).toEqual([change, 'a'])
    }
  })

  test('tests are not shipped, a new mod has no earlier version, and a lower version is not a raised one', () => {
    const at = start('versions-exempt')
    at.write('mods/a/tests/a.test.ts', 'export const a = 1\n')
    tree('versions-exempt', { 'mods/c/.claude-plugin/plugin.json': manifest('0.1.0'), 'mods/c/hooks/register.ts': 'export {}\n' })
    expect(at.mods()).toEqual([])
    at.write('mods/a/hooks/register.ts', 'export const a = 1\n')
    at.write('mods/a/.claude-plugin/plugin.json', manifest('0.1.8'))
    expect(at.mods()).toEqual(['a'])
    at.write('mods/a/.claude-plugin/plugin.json', manifest('0.2.0'))
    expect(at.mods()).toEqual([])
  })

  test('bump raises only the patch versions that need it, and a second run changes nothing', () => {
    const at = start('versions-bump')
    at.write('mods/a/hooks/register.ts', 'export const a = 1\n')
    for (const one of unraised(at.root, at.base)) bump(at.root, one)
    expect(readFileSync(join(at.root, 'mods/a/.claude-plugin/plugin.json'), 'utf8')).toBe(manifest('0.1.10'))
    expect(at.mods()).toEqual([])
    expect(readFileSync(join(at.root, 'mods/b/.claude-plugin/plugin.json'), 'utf8')).toContain('"1.0.0"')
  })

  test('without a base to compare with the check fails rather than passes', () => {
    const at = start('versions-no-base')
    at.git('update-ref', '-d', 'refs/remotes/origin/main')
    expect(baseOf(at.root)).toBeUndefined()
  })

  test('check runs the versions check', () => {
    expect(readFileSync(join(repo, 'scripts/check.ts'), 'utf8')).toContain("'scripts/versions.ts'")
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
    const root = staged('dependency-types', ['rule-promote', 'self-audit', 'done-gate', 'assertion-guard', 'hit-rate', 'zukan'])
    const passing = run([process.execPath, 'scripts/check.ts', 'validate', 'rule-promote'], root)
    const report = /Reports: (\S+)/.exec(passing.output)![1]!
    const summary = JSON.parse(readFileSync(join(root, report, 'summary.json'), 'utf8')) as { results: { check: string; exitCode: number; reused?: true }[] }
    expect(summary.results.find(result => result.check === 'types/rule-promote')).toMatchObject({ exitCode: 0 })
    expect(passing.exitCode).toBe(0)
    const contract = join(root, 'mods/done-gate/types/index.d.ts')
    writeFileSync(contract, readFileSync(contract, 'utf8').replace('isFlagged: boolean', 'isFlagged: string'))
    const failing = run([process.execPath, 'scripts/check.ts', 'validate', 'rule-promote'], root)
    expect(failing.exitCode).toBe(1)
    expect(failing.output).toContain('FAIL types/rule-promote')
    expect(failing.output).toContain('TS2322')
  }, 120_000)

  test('reuses a pass only while its inputs are unchanged, never a failure, and --fresh reruns it', () => {
    const root = staged('reuse', ['port-lantern', 'zukan'])
    const check = (...argv: string[]) => run([process.execPath, 'scripts/check.ts', 'test', ...argv], root)
    expect(check('port-lantern', 'zukan').output).toContain('(2 ran, 0 reused')
    const again = check('port-lantern', 'zukan')
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain('(0 ran, 2 reused')
    expect(check('--fresh', 'port-lantern').output).toContain('(1 ran, 0 reused')

    const suite = join(root, 'mods/port-lantern/tests/port-lantern.test.ts')
    const original = readFileSync(suite, 'utf8')
    writeFileSync(suite, original.replace(/expect\(/, 'expect(1).toBe(2); expect('))
    for (let attempt = 0; attempt < 2; attempt++) {
      const failing = check('port-lantern', 'zukan')
      expect(failing.exitCode).toBe(1)
      expect(failing.output).toContain('(1 ran, 1 reused')
      expect(failing.output).toContain('FAIL test/port-lantern (8 pass, 1 fail)')
      expect(failing.output).toContain('Expected: 2')
      expect(failing.output).toContain('Received: 1')
      expect(failing.output).toContain('Failed: test/port-lantern')
    }
    writeFileSync(suite, original)
    expect(check('port-lantern').output).toContain('(0 ran, 1 reused')
  }, 120_000)

  test('a failure takes back an earlier pass of the same inputs, and a set environment override is never reused', () => {
    const root = staged('reuse-flip', ['port-lantern'])
    const suite = join(root, 'mods/port-lantern/tests/port-lantern.test.ts')
    // The same bytes pass until a moment and fail after it: a gate that turns red with no input changed.
    const flipAt = Date.now() + 6000
    writeFileSync(suite, `${readFileSync(suite, 'utf8')}\ntest('flip', () => expect(Date.now()).toBeLessThan(${flipAt}))\n// reads process.env.CHECK_TOOLING_OVERRIDE\n`)
    const check = (extra: string[] = [], env: Record<string, string> = {}) => {
      const result = Bun.spawnSync([process.execPath, 'scripts/check.ts', 'test', ...extra, 'port-lantern'], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ...env } })
      return `${result.stdout.toString()}${result.stderr.toString()}`
    }
    expect(check()).toContain('PASS 1/1 checks passed (1 ran, 0 reused')
    expect(check([], { CHECK_TOOLING_OVERRIDE: '/elsewhere' })).toContain('PASS 1/1 checks passed (1 ran, 0 reused')
    expect(check()).toContain('PASS 1/1 checks passed (0 ran, 1 reused')
    Bun.sleepSync(Math.max(0, flipAt - Date.now() + 100))
    expect(check(['--fresh'])).toContain('FAIL 0/1')
    expect(check()).toContain('FAIL 0/1 checks passed (1 ran, 0 reused')
  }, 120_000)

  test('a changed dependency or a new untracked file reruns the checks that read it', () => {
    const root = staged('reuse-git', ['loopback', 'self-audit', 'done-gate', 'sandbox-lens', 'hit-rate', 'assertion-guard', 'zukan'])
    expect(run(['git', 'init', '-q'], root).exitCode).toBe(0)
    const validate = () => run([process.execPath, 'scripts/check.ts', 'validate', 'loopback', 'done-gate'], root)
    expect(validate().output).toContain('(3 ran, 0 reused')
    expect(validate().output).toContain('(0 ran, 3 reused')
    writeFileSync(join(root, 'mods/done-gate/hooks/extra.ts'), 'export const extra = 1\n')
    expect(validate().output).toContain('(3 ran, 0 reused')
    writeFileSync(join(root, 'mods/loopback/hooks/extra.ts'), 'export const extra = 1\n')
    expect(validate().output).toContain('(2 ran, 1 reused')
  }, 120_000)

  test('the portable tests and mod suites run one at a time with nothing else running; the other checks run side by side', () => {
    const root = staged('phases', ['port-lantern', 'zukan', 'tool-row'])
    const result = run([process.execPath, 'scripts/check.ts', 'all', 'port-lantern', 'zukan', 'tool-row'], root)
    const report = /Reports: (\S+)/.exec(result.output)![1]!
    const { results } = JSON.parse(readFileSync(join(root, report, 'summary.json'), 'utf8')) as { results: { check: string; startedMs: number; endedMs: number }[] }
    const overlaps = (a: { startedMs: number; endedMs: number }, b: { startedMs: number; endedMs: number }) => a.startedMs < b.endedMs && b.startedMs < a.endedMs
    const alone = (check: string) => check === 'portable' || check.startsWith('test/')
    const suites = results.filter(r => alone(r.check))
    expect(suites.map(r => r.check).sort()).toEqual(['portable', 'test/port-lantern', 'test/tool-row', 'test/zukan'])
    for (const suite of suites) expect(results.filter(r => r !== suite && overlaps(r, suite)).map(r => r.check)).toEqual([])
    const others = results.filter(r => !alone(r.check))
    expect(others.length).toBeGreaterThan(3)
    // One CPU makes one worker: nothing can overlap there, and the isolation above is what matters.
    expect(others.some(a => others.some(b => a !== b && overlaps(a, b)))).toBe(availableParallelism() > 1)
  }, 120_000)

  test('says when a run is not the full check', () => {
    const root = staged('scope', ['port-lantern'])
    const result = run([process.execPath, 'scripts/check.ts', 'validate', 'port-lantern'], root)
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('Not a full check: only validate, 1 of 1 mods.')
  }, 60_000)
})
