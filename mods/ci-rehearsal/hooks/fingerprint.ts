/** The filesystem/process boundary used by both independently installed mods. */
export type GitReader = {
  session: { cwd(): Promise<string> }
  process: { run(argv: string[], init?: { cwd?: string; stdin?: string }): Promise<{
    exitCode: number
    stdout: string
    stderr: string
    isStdoutTruncated?: boolean
    isStderrTruncated?: boolean
  }> }
  fs: { stat(path: string): Promise<{ kind: string; isLink?: boolean }> }
}

/** A single captured tracked diff, with repository-relative paths and raw untracked content identities. */
export type Changes = {
  root: string
  patch: string
  changed: string[]
  untracked: string[]
  files: number
  insertions: number
  deletions: number
  fingerprint: string
}

// User-facing diff drivers and display settings must not change what a review or CI result covers.
const changeDiffArgs = (from: string) => [
  'diff', from, '--numstat', '-z', '--patch', '--full-index',
  '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative',
  '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/', '--', ':/',
]

const incomplete = () => new Error('Git の変更を完全に取得できず、差分を確認できません')

/** --numstat -z ends its records with an extra NUL before the patch; paths themselves cannot contain NUL. */
export function trackedChanges(text: string): Pick<Changes, 'patch' | 'changed' | 'files' | 'insertions' | 'deletions'> {
  if (text === '') return { patch: '', changed: [], files: 0, insertions: 0, deletions: 0 }
  const boundary = text.indexOf('\0\0')
  if (boundary < 0) throw incomplete()
  const parts = text.slice(0, boundary).split('\0')
  const patch = text.slice(boundary + 2)
  if (!patch.startsWith('diff --git ')) throw incomplete()
  const changed: string[] = []
  let insertions = 0
  let deletions = 0
  for (let i = 0; i < parts.length; i++) {
    const row = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i]!)
    if (row === null || (row[1] === '-') !== (row[2] === '-')) throw incomplete()
    let name = row[3]!
    if (name === '') {
      // A rename/copy has an empty path on the count row, then the old and new names.
      const old = parts[++i]
      name = parts[++i] ?? ''
      if (old === undefined || old === '') throw incomplete()
    }
    if (name === '') throw incomplete()
    changed.push(name)
    if (row[1] !== '-') {
      insertions += Number(row[1])
      deletions += Number(row[2])
    }
  }
  return { patch, changed, files: changed.length, insertions, deletions }
}

/**
 * All Git reads use one repository root. Counts, paths and patch come from one diff invocation,
 * so callers can hand that exact patch to reviewers instead of reading it again after a model fork.
 * This is an observation of a live working tree, not an atomic filesystem snapshot.
 */
export async function readChanges($: GitReader, from: string): Promise<Changes> {
  const cwd = await $.session.cwd()
  const checked = async (args: string[], directory: string) => {
    const ran = await $.process.run(['git', ...args], { cwd: directory })
    if (ran.exitCode !== 0 || ran.isStdoutTruncated) throw incomplete()
    return ran.stdout
  }
  const root = (await checked(['rev-parse', '--show-toplevel'], cwd)).replace(/\r?\n$/, '')
  if (root === '') throw incomplete()
  const tracked = trackedChanges(await checked(changeDiffArgs(from), root))
  const names = await checked(['ls-files', '-z', '--full-name', '--others', '--exclude-standard', '--', ':/'], root)
  if (names !== '' && !names.endsWith('\0')) throw incomplete()
  const untracked = names === '' ? [] : names.slice(0, -1).split('\0')
  const blobs = await untrackedHashes($, untracked, root)
  return { root, ...tracked, untracked, files: tracked.files + untracked.length, fingerprint: JSON.stringify([tracked.patch, untracked, blobs]) }
}

// `hash-object --stdin-paths` reads Git's C-style quoting, not NUL-delimited
// paths or JSON escapes such as \u0001. Keep each filename on one input line.
const quotedPath = (path: string) => `"${path.replace(/[\x00-\x1f\x7f"\\]/g, ch =>
  ch === '"' || ch === '\\' ? `\\${ch}` : `\\${ch.charCodeAt(0).toString(8).padStart(3, '0')}`,
)}"`

const failed = () => new Error('未追跡ファイルの内容を取得できず、差分を確認できません')

/**
 * FsStat does not expose mode bits. A raw no-index diff tells Git's executable
 * mode without printing file contents, even for a large file. Each name stays
 * a separate argv word; NUL records also preserve newlines in a filename.
 */
async function untrackedModes($: GitReader, files: readonly string[], root: string): Promise<string[]> {
  const modes: string[] = []
  for (let start = 0; start < files.length; start += 32) {
    const batch = await Promise.all(files.slice(start, start + 32).map(async name => {
      const ran = await $.process.run([
        'git', '-c', 'core.fileMode=true', 'diff', '--no-index', '--raw', '--no-abbrev', '-z',
        '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--', '/dev/null', name,
      ], { cwd: root })
      const [header, path, end, ...extra] = ran.stdout.split('\0')
      const mode = /^:000000 (100644|100755) [a-f0-9]+ [a-f0-9]+ A$/.exec(header ?? '')?.[1]
      // /dev/null against a regular file is always a new-file difference, even
      // when the file is empty. A missing/replaced path or incomplete output is
      // a measurement failure, never an assumed non-executable file.
      if (ran.exitCode !== 1 || ran.isStdoutTruncated || mode === undefined || path !== name || end !== '' || extra.length > 0) throw failed()
      return mode
    }))
    modes.push(...batch)
  }
  return modes
}

/**
 * Regular files are hashed together. A link's content is its target name, not
 * the bytes of the file it points to; no-index diff reads that name even for a
 * dangling link. Never replace an unreadable or incomplete snapshot with ''.
 */
async function untrackedHashes($: GitReader, names: readonly string[], root: string): Promise<string> {
  if (names.length === 0) return ''
  const files: string[] = []
  const links: string[] = []
  try {
    // The caller supplies the paths' base (the repository root for readChanges).
    // fs otherwise resolves against the plugin directory, so every file read is absolute.
    const cwd = root
    const directory = cwd.replace(/\/$/, '')
    // Bound outstanding host calls while retaining one hash process for regular files.
    for (let start = 0; start < names.length; start += 32) {
      const batch = names.slice(start, start + 32)
      const stats = await Promise.all(batch.map(name => $.fs.stat(`${directory}/${name}`)))
      for (const [i, stat] of stats.entries()) {
        if (stat.isLink) links.push(batch[i]!)
        else if (stat.kind === 'file') files.push(batch[i]!)
        else throw failed()
      }
    }

    const modes = await untrackedModes($, files, root)
    let blobs: string[] = []
    if (files.length > 0) {
      // A worktree run reads the raw bytes, before clean filters or EOL normalization.
      // --stdin-paths resolves relative names from the repository root, not cwd.
      const paths = files.map(name => quotedPath(`${directory}/${name}`))
      const ran = await $.process.run(['git', 'hash-object', '--no-filters', '--stdin-paths'], { cwd, stdin: `${paths.join('\n')}\n` })
      blobs = ran.stdout.trimEnd().split('\n')
      if (ran.exitCode !== 0 || ran.isStdoutTruncated || blobs.length !== files.length || blobs.some(blob => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(blob))) {
        throw failed()
      }
    }
    const entries = files.map((name, i) => [name, 'file', modes[i], blobs[i]])
    for (const name of links) {
      const ran = await $.process.run(['git', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', '/dev/null', name], { cwd })
      // A non-empty symlink against /dev/null is a difference (exit 1), not an error.
      if (ran.exitCode !== 1 || ran.isStdoutTruncated || !ran.stdout.includes('new file mode 120000\n')) throw failed()
      entries.push([name, 'link', ran.stdout])
    }
    return JSON.stringify(entries)
  } catch {
    throw failed()
  }
}
