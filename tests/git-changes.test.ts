import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { readChanges as reviewChanges, trackedChanges, type GitReader } from '../mods/review-mods/hooks/fingerprint'
import { readChanges as debateChanges } from '../mods/defense-debate/hooks/fingerprint'

/** Real Git and files, with only the plugin's process/filesystem boundary adapted to this runtime. */
async function repository(run: (fixture: {
  root: string
  write(path: string, text: string | Uint8Array): void
  git(...argv: string[]): string
  reader(cwd?: string): GitReader
}) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'claude-mods-git-'))
  const root = join(directory, 'repository with spaces')
  mkdirSync(root)
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1' }
  const execute = (argv: string[], init?: { cwd?: string; stdin?: string }) => {
    const result = spawnSync(argv[0]!, argv.slice(1), { cwd: init?.cwd ?? root, input: init?.stdin, encoding: 'utf8', env })
    if (result.error !== undefined) throw result.error
    return { exitCode: result.status ?? -1, stdout: result.stdout, stderr: result.stderr }
  }
  const git = (...argv: string[]) => {
    const result = execute(['git', ...argv])
    if (result.exitCode !== 0) throw new Error(result.stderr)
    return result.stdout
  }
  const write = (path: string, text: string | Uint8Array) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const reader = (cwd = root): GitReader => ({
    session: { cwd: async () => cwd },
    process: { run: async (argv, init) => execute(argv, init) },
    fs: { stat: async path => {
      const stat = lstatSync(path)
      return { kind: stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other', isLink: stat.isSymbolicLink() }
    } },
  })
  try {
    git('init', '-q')
    git('config', 'user.email', 'git-test@example.invalid')
    git('config', 'user.name', 'Git regression test')
    write('root.txt', 'before\n')
    write('nested/inside.txt', 'inside\n')
    write('sibling/file.txt', 'sibling\n')
    write('binary.dat', new Uint8Array([0, 1, 2, 3]))
    git('add', '.')
    git('commit', '-qm', 'baseline')
    await run({ root, write, git, reader })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

for (const [name, capture] of [['review', reviewChanges], ['debate', debateChanges]] as const) {
  describe(`${name}: repository observation through real Git`, () => {
    test('nested sessions see tracked and untracked changes across the whole repository', () => repository(async ({ root, write, git, reader }) => {
      git('config', 'diff.relative', 'true')
      write('root.txt', 'after\n')
      write('new.txt', 'root untracked\n')
      write('sibling/new.txt', 'sibling untracked\n')
      const nested = await capture(reader(join(root, 'nested')), 'HEAD')
      const top = await capture(reader(), 'HEAD')
      expect(nested).toEqual(top)
      expect(nested.changed).toEqual(['root.txt'])
      expect(nested.untracked).toEqual(['new.txt', 'sibling/new.txt'])
      expect(nested.files).toBe(3)
      expect(nested.patch).toContain('+after')
      write('sibling/new.txt', 'changed outside the session\n')
      expect((await capture(reader(join(root, 'nested')), 'HEAD')).fingerprint).not.toBe(nested.fingerprint)
    }))

    test('display settings and external diff/textconv programs cannot replace the observed patch', () => repository(async ({ root, write, git, reader }) => {
      write('root.txt', 'after\n')
      const before = await capture(reader(), 'HEAD')
      const driver = join(dirname(root), 'driver.sh')
      writeFileSync(driver, '#!/bin/sh\nprintf replaced\\n\ntouch "$0.ran"\n')
      chmodSync(driver, 0o755)
      // These paths are under a directory with no spaces, so Git invokes the executable directly.
      git('config', 'diff.external', driver)
      git('config', 'diff.hidden.textconv', driver)
      git('config', 'color.ui', 'always')
      git('config', 'diff.relative', 'true')
      git('config', 'diff.noprefix', 'true')
      write('.git/info/attributes', '*.txt diff=hidden\n')
      const after = await capture(reader(join(root, 'nested')), 'HEAD')
      expect(after).toEqual(before)
      expect(after.patch).not.toContain('\u001b[')
      expect(existsSync(`${driver}.ran`)).toBe(false)
    }))

    test('distinct tracked binary contents keep distinct full blob identities', () => repository(async ({ write, reader }) => {
      write('binary.dat', new Uint8Array([0, 4, 5, 6]))
      const first = await capture(reader(), 'HEAD')
      write('binary.dat', new Uint8Array([0, 7, 8, 9]))
      const second = await capture(reader(), 'HEAD')
      expect(first.changed).toEqual(['binary.dat'])
      expect(first.files).toBe(1)
      expect(first.insertions).toBe(0)
      expect(first.deletions).toBe(0)
      expect(first.patch).toMatch(/index [a-f0-9]{40,64}\.\.[a-f0-9]{40,64}/)
      expect(second.fingerprint).not.toBe(first.fingerprint)
    }))

    test('raw untracked bytes are not normalized by attributes or clean filters', () => repository(async ({ write, git, reader }) => {
      write('.git/info/attributes', '*.txt text eol=lf\n')
      write('new.txt', 'one\r\n')
      const before = await capture(reader(), 'HEAD')
      write('new.txt', 'one\n')
      const after = await capture(reader(), 'HEAD')
      expect(after.patch).toBe(before.patch)
      expect(after.fingerprint).not.toBe(before.fingerprint)
      expect(git('status', '--short')).toContain('new.txt')
    }))

    test('an untracked executable-bit change invalidates the snapshot even when core.fileMode is false', () => repository(async ({ root, write, git, reader }) => {
      git('config', 'core.fileMode', 'false')
      write('new.sh', '#!/bin/sh\nexit 0\n')
      chmodSync(join(root, 'new.sh'), 0o644)
      const before = await capture(reader(), 'HEAD')
      expect(spawnSync('sh', ['-c', './new.sh'], { cwd: root }).status).toBe(126)
      chmodSync(join(root, 'new.sh'), 0o755)
      const after = await capture(reader(), 'HEAD')
      expect(spawnSync('sh', ['-c', './new.sh'], { cwd: root }).status).toBe(0)
      expect(after.patch).toBe(before.patch)
      expect(after.fingerprint).not.toBe(before.fingerprint)
    }))

    test('mode reads stay small for large files, and incomplete mode evidence is rejected', () => repository(async ({ write, reader }) => {
      write('large.bin', new Uint8Array(2_000_000))
      const host = reader()
      const real = host.process.run
      let modeBytes = 0
      host.process.run = async (argv, init) => {
        const result = await real(argv, init)
        if (argv.includes('--raw')) modeBytes = result.stdout.length
        return result
      }
      expect((await capture(host, 'HEAD')).untracked).toEqual(['large.bin'])
      expect(modeBytes).toBeGreaterThan(0)
      expect(modeBytes).toBeLessThan(256)
      for (const failure of ['exit', 'truncated', 'malformed'] as const) {
        host.process.run = async (argv, init) => {
          const result = await real(argv, init)
          if (!argv.includes('--raw')) return result
          return failure === 'exit' ? { ...result, exitCode: 128 }
            : failure === 'truncated' ? { ...result, isStdoutTruncated: true }
            : { ...result, stdout: result.stdout.slice(0, -1) }
        }
        await expect(capture(host, 'HEAD')).rejects.toThrow('未追跡ファイル')
      }
    }))

    test('NUL-delimited paths preserve tabs, newlines, quotes, Unicode and staged renames', () => repository(async ({ write, git, reader }) => {
      const old = 'old\tline\n日本語.txt'
      const renamed = 'new\tline\n日本語.txt'
      write(old, 'rename me\n')
      git('add', '.')
      git('commit', '-qm', 'file before rename')
      git('mv', old, renamed)
      const names = ['"quoted.txt', 'tab\tnew.txt', 'line\nnew.txt', 'back\\slash.txt', '日本語.txt']
      for (const file of names) write(file, 'untracked\n')
      const seen = await capture(reader(), 'HEAD')
      expect(seen.changed).toEqual([renamed])
      expect(seen.files).toBe(1 + names.length)
      expect([...seen.untracked].sort()).toEqual([...names].sort())
    }))

    test('dangling symlink targets participate without following their destinations', () => repository(async ({ root, reader }) => {
      symlinkSync('missing-a', join(root, 'link'))
      const before = await capture(reader(join(root, 'nested')), 'HEAD')
      rmSync(join(root, 'link'))
      symlinkSync('missing-b', join(root, 'link'))
      const after = await capture(reader(join(root, 'nested')), 'HEAD')
      expect(after.untracked).toEqual(['link'])
      expect(after.fingerprint).not.toBe(before.fingerprint)
    }))

    test('committed changes since the chosen base and working edits share one captured patch', () => repository(async ({ write, git, reader }) => {
      const base = git('rev-parse', 'HEAD').trim()
      write('root.txt', 'committed change\n')
      git('add', '.')
      git('commit', '-qm', 'branch commit')
      write('sibling/file.txt', 'working edit\n')
      const seen = await capture(reader(), base)
      expect(seen.changed).toEqual(['root.txt', 'sibling/file.txt'])
      expect(seen.files).toBe(2)
      expect(seen.patch).toContain('+committed change')
      expect(seen.patch).toContain('+working edit')
    }))

    test('deletions and executable mode changes remain tracked changes', () => repository(async ({ root, git, reader }) => {
      git('rm', '-q', 'root.txt')
      chmodSync(join(root, 'nested/inside.txt'), 0o755)
      const seen = await capture(reader(), 'HEAD')
      expect(seen.changed).toEqual(['nested/inside.txt', 'root.txt'])
      expect(seen.files).toBe(2)
      expect(seen.deletions).toBe(1)
      expect(seen.patch).toContain('new mode 100755')
      expect(seen.patch).toContain('deleted file mode 100644')
    }))

    test('failed or truncated Git reads cannot become an empty successful observation', () => repository(async ({ write, reader }) => {
      write('root.txt', 'after\n')
      for (const failure of ['exit', 'truncated'] as const) {
        const host = reader()
        const real = host.process.run
        host.process.run = async (argv, init) => {
          const result = await real(argv, init)
          return argv[1] !== 'diff' ? result : failure === 'exit' ? { ...result, exitCode: 128 } : { ...result, isStdoutTruncated: true }
        }
        await expect(capture(host, 'HEAD')).rejects.toThrow('差分を確認できません')
      }
    }))

    test('a disappearing untracked file reports a measurement failure', () => repository(async ({ write, reader }) => {
      write('new.txt', 'untracked\n')
      const host = reader()
      host.fs.stat = async () => { throw new Error('ENOENT') }
      await expect(capture(host, 'HEAD')).rejects.toThrow('未追跡ファイル')
    }))
  })
}

test('the distributed Git reader copies remain byte-identical', () => {
  expect(readFileSync(new URL('../mods/review-mods/hooks/fingerprint.ts', import.meta.url), 'utf8'))
    .toBe(readFileSync(new URL('../mods/defense-debate/hooks/fingerprint.ts', import.meta.url), 'utf8'))
})

test('malformed/truncated combined diff records fail instead of silently dropping paths', () => {
  for (const text of ['1\t2\tfile', '1\t-\tfile\0\0diff --git a/file b/file\n', '1\t2\t\0old\0\0diff --git a/old b/new\n', '1\t2\tfile\0\0']) {
    expect(() => trackedChanges(text)).toThrow('差分を確認できません')
  }
})

test('counts come from the same NUL-delimited records as the captured paths', () => {
  const seen = trackedChanges('7\t1\ta.txt\0' + '3\t0\tb.txt\0\0diff --git a/a.txt b/a.txt\n')
  expect({ files: seen.files, insertions: seen.insertions, deletions: seen.deletions })
    .toEqual({ files: 2, insertions: 10, deletions: 1 })
  expect(seen.changed).toEqual(['a.txt', 'b.txt'])
})
