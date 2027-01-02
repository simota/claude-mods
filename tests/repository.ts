import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { GitReader } from '../mods/bug-review/hooks/fingerprint'

/** Real Git and files, with only the plugin's process/filesystem boundary adapted to this runtime. */
export async function repository(run: (fixture: {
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
