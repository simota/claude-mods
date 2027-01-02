// The engine beneath a review mod, as its tests see it: a repository with one modified file, and the three agents' CLIs.
// The review mods hold this same file but for their own names in quotes (scripts/copies.ts); what differs is in sample.ts.
import { mock } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { ModelForkResult, On, RenderElement } from 'claude-code'

import type { Reviewer, Scope } from '../types'
import { agentArgv, hash } from '../hooks/agents'
import { reviewAsk } from '../hooks/reviewers'
import { SAMPLE } from './sample'

export const SURFACES = ['terminal', 'desktop'] as const

/** An answer held to the mod's schema. */
export const answerOf = (findings: readonly unknown[], summary = '', coverage: unknown = SAMPLE.coverage) => JSON.stringify({ findings, ...(coverage === undefined ? {} : { coverage }), summary })

export const clean = (summary = '', coverage?: unknown) => answerOf([], summary, coverage)

export const FINDINGS = {
  summary: 'avg が空リストで落ちます',
  findings: [
    { file: 'm.tsx', line: 5, severity: 'low', title: '型注釈がない', ...SAMPLE.detail('読みにくい') },
    { file: 'm.tsx', line: 4, severity: 'high', title: '空リストで ZeroDivisionError', ...SAMPLE.detail('avg([]) が例外を投げる') },
  ],
}

export const lines = (all: unknown[]) => all.map(one => JSON.stringify(one)).join('\n') + '\n'

// What `codex exec --json` prints around its last message.
export const events = (message: string) =>
  lines([
    { type: 'thread.started', thread_id: 't' },
    { type: 'item.started', item: { type: 'command_execution', command: "/bin/zsh -lc 'git diff HEAD'" } },
    { type: 'item.completed', item: { type: 'agent_message', text: message } },
    { type: 'turn.completed' },
  ])

// What `claude -p --output-format stream-json` prints: the schema-held answer rides on the result.
export const printEvents = (message: string) => {
  let answer: unknown
  try {
    answer = JSON.parse(message)
  } catch {
    answer = undefined
  }
  return lines([
    { type: 'system', subtype: 'init' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git diff HEAD' } }] } },
    { type: 'result', subtype: 'success', is_error: false, result: message, ...(answer === undefined ? {} : { structured_output: answer }) },
  ])
}

// What `agy -p --output-format stream-json` prints, as agy 1.4.10 did: steps, then a result holding the answer.
export const agyEvents = (message: string) => {
  let answer: unknown
  try {
    answer = JSON.parse(message)
  } catch {
    answer = undefined
  }
  return lines([
    { event: 'init', init: { cwd: '/w/app', permission_mode: 'request-review' } },
    { event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'git diff HEAD' } } } },
    { event: 'result', result: { status: 'SUCCESS', response: `前置き\n${message}`, ...(answer === undefined ? {} : { structured_output: answer }) } },
  ])
}

export type Child = { rawStdout?: string; answer?: string; stderr: string; code: number; hangMs?: number }

export const OK: Child = { answer: answerOf(FINDINGS.findings, FINDINGS.summary), stderr: '', code: 0 }

export type World = {
  /** The one modified file. */
  changedFile: string
  patch: string
  cwd: string
  repoRoot: string
  rootFiles: Record<string, string>
  rootUntracked: Record<string, string>
  statPaths: string[]
  normalizeLineEndings: boolean
  // Untracked files by name, each with the blob hash git would give its content.
  untracked: Record<string, string>
  executable: string[]
  links: Record<string, string>
  nonFiles: string[]
  gitFailure?: string
  gitTruncated?: string
  headMode?: 'no-repository' | 'unborn'
  // The refs that exist besides HEAD, and what origin/HEAD names; none by default, so the uncommitted changes alone are reviewed.
  refs: string[]
  originHead?: string
  // The working tree against the merge base: the branch's commits and the uncommitted changes.
  basePatch: string
  // HEAD shares no history with the refs: an orphan branch, or a shallow clone without the ancestor.
  isUnrelated?: boolean
  // The branch checked out; main by default.
  branch: string
  // The refs holding HEAD: the branch's pushed copy, a branch cut from it.
  holdingHead: string[]
  // The refs holding where the branch left, and how many commits each has past it; every ref, none past it, by default.
  holdingFork?: Record<string, number>
  // Git before 2.41, without for-each-ref's ahead-behind.
  isOldGit?: boolean
  // The branches the first-parent walk stopped at, as rev-list was handed them.
  stoppedAt?: string
  hashOutput?: string
  spawned: string[][]
  // What each spawn was given on standard input, by reviewer.
  inputs: Partial<Record<Reviewer, string>>
  // Where each reviewer was started, when not the session's directory.
  cwds: Partial<Record<Reviewer, string>>
  // A concurrent edit while the model prepares the intent must not replace the captured patch.
  forkChangePatch?: string
  // What the session's fork answers when asked for the brief, and every prompt it was asked.
  fork: ModelForkResult | 'throws'
  forkPrompts: string[]
  // The fork answers only once the clock passes this.
  forkDelayMs?: number
  // `git log --format=%x1e%B mb1..HEAD`: the commits under review, newest first.
  commitLog: string
  filled: string[]
  status: (string | undefined)[]
  // What each reviewer's next spawn does: answer, fail, or hang until the clock passes `hangMs`.
  children: Record<Reviewer, Child>
  // Reviewers whose command is not on PATH.
  missing: Reviewer[]
  clock: MockClock
}

const normalizedPath = (path: string) => {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  return `/${parts.join('/')}`
}

// The engine beneath the plugin: a repository with one modified file, and each reviewer as `children` says.
export function world(on: On): World {
  const w: World = {
    changedFile: 'm.tsx',
    patch: 'diff --git a/m.tsx b/m.tsx\n+def avg(xs):\n',
    cwd: '/w/app',
    repoRoot: '/w/app',
    rootFiles: {},
    rootUntracked: {},
    statPaths: [],
    normalizeLineEndings: false,
    untracked: {},
    executable: [],
    links: {},
    nonFiles: [],
    refs: [],
    branch: 'main',
    holdingHead: [],
    basePatch: 'diff --git a/m.tsx b/m.tsx\n+def avg(xs):\ndiff --git a/n.css b/n.css\n+x = 1\n',
    fork: { isAnswered: false, reason: 'nothing-to-fork' },
    forkPrompts: [],
    commitLog: '\x1efeat: avg を足す\n\n空リストは 0 を返すと決めた\n\n\x1echore: n.css\n\n',
    spawned: [],
    inputs: {},
    cwds: {},
    filled: [],
    status: [],
    children: { claude: OK, codex: OK, agy: OK },
    missing: [],
    clock: mock.clock(on, { now: 1_000 }),
  }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: w.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', ($, e) => {
    w.status.push(e.text)
    return { value: undefined }
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('model.fork', async ($, e) => {
    w.forkPrompts.push(e.prompt)
    if (w.forkDelayMs !== undefined) await w.clock.sleep(w.forkDelayMs)
    if (w.forkChangePatch !== undefined) w.patch = w.forkChangePatch
    if (w.fork === 'throws') throw new Error('overloaded')
    return { value: w.fork }
  })
  on('prompt.fill', ($, e) => {
    w.filled.push(e.text)
    return { isFilled: true } as never
  })
  on('process.run', async ($, e) => {
    // Fault injection names the Git operation independently of clean-filter mode.
    const allUntracked = e.argv.at(-1) === ':/'
    const scopedArgv = allUntracked ? e.argv.slice(0, -2) : e.argv
    const capture = e.argv.includes('--numstat')
    const format = new Set(['--no-filters', '--full-name', ...(capture ? ['--numstat', '-z', '--patch', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/'] : [])])
    const argv = scopedArgv.filter(arg => !format.has(arg)).join(' ')
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: argv === w.gitTruncated } }) as never
    const failed = () => ({ value: { exitCode: 128, stdout: '', stderr: 'cannot read the working tree' } }) as never
    if (argv === w.gitFailure) return failed()
    if (argv === 'git rev-parse HEAD') {
      if (w.headMode === 'no-repository') return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' } } as never
      if (w.headMode === 'unborn') return { value: { exitCode: 128, stdout: 'HEAD\n', stderr: 'fatal: ambiguous argument HEAD: unknown revision\n' } } as never
      return ok('abc\n')
    }
    if (argv === 'git rev-parse --show-toplevel') return ok(`${w.repoRoot}\n`)
    if (argv === 'git rev-parse --is-inside-work-tree') return w.headMode === 'no-repository' ? failed() : ok('true\n')
    if (argv === 'git symbolic-ref --quiet HEAD') return ok(`refs/heads/${w.branch}\n`)
    // Git lists refs sorted by their full name, the checked-out branch among them.
    const full = (ref: string) => (ref.startsWith('origin/') ? `refs/remotes/${ref}` : `refs/heads/${ref}`)
    const listed = (refs: string[]) => ok([...new Set(refs)].map(full).sort().map(ref => `${ref}\n`).join(''))
    const holdingFork = () => Object.entries(w.holdingFork ?? Object.fromEntries(w.refs.map(ref => [ref, 0])))
    if (argv === 'git for-each-ref --format=%(refname) refs/heads refs/remotes') return listed([...w.refs, w.branch, ...(w.originHead === undefined ? [] : ['origin/HEAD'])])
    if (argv === 'git for-each-ref --no-contains HEAD --format=%(refname) refs/heads refs/remotes') return listed(w.refs.filter(ref => ref !== w.branch && !w.holdingHead.includes(ref)))
    if (argv === 'git rev-list --count --first-parent HEAD --stdin') {
      w.stoppedAt = e.init?.stdin
      return ok('2\n')
    }
    if (argv === 'git rev-parse --verify --quiet HEAD~2^{commit}') return w.isUnrelated === true ? { value: { exitCode: 1, stdout: '', stderr: '' } } as never : ok('fork1\n')
    if (argv === 'git for-each-ref --contains fork1 --format=%(refname)%09%(ahead-behind:fork1) refs/heads refs/remotes') {
      if (w.isOldGit === true) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: unknown field name: ahead-behind:fork1\n' } } as never
      return ok(holdingFork().map(([ref, ahead]) => [full(ref), ahead] as const).sort(([a], [b]) => a.localeCompare(b)).map(([ref, ahead]) => `${ref}\t${ahead} 0\n`).join(''))
    }
    if (argv === 'git for-each-ref --contains fork1 --format=%(refname) refs/heads refs/remotes') return listed(holdingFork().map(([ref]) => ref))
    if (e.argv[1] === 'rev-list' && e.argv[3]?.startsWith('fork1..refs/')) {
      const ahead = holdingFork().find(([ref]) => e.argv[3] === `fork1..${full(ref)}`)
      return ahead === undefined ? failed() : ok(`${ahead[1]}\n`)
    }
    if (argv === 'git show-ref --verify --quiet refs/heads/main') return { value: { exitCode: w.headMode === 'unborn' ? 1 : 0, stdout: '', stderr: '' } } as never
    if (argv === 'git symbolic-ref --short refs/remotes/origin/HEAD') return w.originHead === undefined ? { value: { exitCode: 1, stdout: '', stderr: '' } } as never : ok(`${w.originHead}\n`)
    if (e.argv[1] === 'rev-parse' && e.argv[2] === '--verify') return w.refs.includes(e.argv[4]!.replace('^{commit}', '')) ? ok('def\n') : { value: { exitCode: 1, stdout: '', stderr: '' } } as never
    if (e.argv[1] === 'merge-base' && w.refs.includes(e.argv[2]!) && w.isUnrelated !== true) return ok('mb1\n')
    if (capture && argv === 'git diff mb1') return ok(w.basePatch === '' ? '' : `2\t0\tm.tsx\0${'2\t0\tn.css'}\0\0${w.basePatch}`)
    if (capture && argv === 'git diff HEAD') return ok(w.patch === '' ? '' : `3\t0\t${w.changedFile}\0\0${w.patch}`)
    if (argv === 'git diff mb1 --shortstat') return ok(w.basePatch === '' ? '' : ' 2 files changed, 4 insertions(+)\n')
    if (argv === 'git diff mb1') return ok(w.basePatch)
    if (argv === 'git diff -z --name-only mb1') return ok('m.tsx\0n.css\0')
    if (argv === 'git log --format=%x1e%B mb1..HEAD') return ok(w.commitLog)
    if (argv === 'git diff -z --name-only HEAD') {
      return ok(w.patch === '' ? '' : 'm.tsx\0')
    }
    if (argv === 'git diff HEAD --shortstat') return ok(w.patch === '' ? '' : ' 1 file changed, 3 insertions(+)\n')
    if (argv === 'git diff HEAD') return ok(w.patch)
    if (argv === 'git ls-files -z --others --exclude-standard') {
      if (e.argv.includes('--full-name')) {
        const below = w.cwd === w.repoRoot ? '' : `${w.cwd.slice(w.repoRoot.length + 1)}/`
        return ok([...Object.keys(w.untracked).map(name => `${below}${name}`), ...(allUntracked ? Object.keys(w.rootUntracked) : [])].map(name => `${name}\0`).join(''))
      }
      const prefix = '../'.repeat(w.cwd === w.repoRoot ? 0 : w.cwd.slice(w.repoRoot.length + 1).split('/').length)
      const outside = allUntracked ? Object.keys(w.rootUntracked).map(name => `${prefix}${name}`) : []
      return ok([...Object.keys(w.untracked), ...outside].map(name => `${name}\0`).join(''))
    }
    if (e.argv.includes('--no-index') && e.argv.includes('--raw')) {
      const name = e.argv.at(-1) ?? ''
      const mode = w.executable.includes(name) ? '100755' : '100644'
      return { value: { exitCode: 1, stdout: `:000000 ${mode} ${'0'.repeat(40)} ${'0'.repeat(40)} A\0${name}\0`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv === 'git hash-object --stdin-paths') {
      if (w.hashOutput !== undefined) return ok(w.hashOutput)
      // Git accepts raw lines, or C-style quoted names. It rejects a broken quoted
      // line and a name that does not exist, rather than inventing a blob for it.
      const names = (e.init?.stdin ?? '').split('\n').filter(line => line !== '').map(line => {
        if (!line.startsWith('"')) return line
        if (!line.endsWith('"')) return undefined
        return line.slice(1, -1).replace(/\\([0-3][0-7]{2}|[abtnvfr"\\])/g, (_, escaped: string) =>
          /^[0-3]/.test(escaped) ? String.fromCharCode(parseInt(escaped, 8)) : ({ a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\' }[escaped] ?? escaped),
        )
      })
      // Unlike positional hash-object paths, --stdin-paths interprets a relative
      // name from the repository root, even when the process cwd is a subdirectory.
      const contents = names.map(name => {
        if (name === undefined) return undefined
        const absolute = normalizedPath(name.startsWith('/') ? name : `${w.repoRoot}/${name}`)
        if (absolute.startsWith(`${w.cwd}/`)) {
          const relative = absolute.slice(w.cwd.length + 1)
          return relative in w.links ? undefined : w.untracked[relative]
        }
        return absolute.startsWith(`${w.repoRoot}/`) ? (w.rootUntracked[absolute.slice(w.repoRoot.length + 1)] ?? w.rootFiles[absolute.slice(w.repoRoot.length + 1)]) : undefined
      })
      if (contents.some(bytes => bytes === undefined)) return failed()
      return ok(contents.map(bytes => {
        const content = w.normalizeLineEndings && !e.argv.includes('--no-filters') ? bytes!.replace(/\r\n/g, '\n') : bytes!
        return `${hash(content).padStart(40, '0')}\n`
      }).join(''))
    }
    if (e.argv.slice(0, 8).join(' ') === 'git diff --no-index --no-ext-diff --no-textconv --no-color -- /dev/null') {
      const absolute = normalizedPath(`${e.init?.cwd ?? w.cwd}/${e.argv[8]!}`)
      const name = absolute.startsWith(`${w.cwd}/`) ? absolute.slice(w.cwd.length + 1) : e.argv[8]!
      return name in w.links
        ? { value: { exitCode: 1, stdout: `new file mode 120000\n+${w.links[name]}\n`, stderr: '', isStdoutTruncated: argv === w.gitTruncated } } as never
        : failed()
    }
    return { value: { exitCode: 1, stdout: '', stderr: '' } } as never
  })
  on('fs.stat', ($, e) => {
    // The test engine resolves filesystem paths against the plugin's directory.
    w.statPaths.push(e.path)
    if (Object.keys(w.rootUntracked).some(name => normalizedPath(e.path) === `${w.repoRoot}/${name}`)) return { value: { kind: 'file', size: 4, mtimeMs: 0, isLink: false } }
    const name = Object.keys(w.untracked).find(name => e.path === name || e.path.endsWith(`/${name}`))
    if (name === undefined) throw new Error('ENOENT')
    return { value: { kind: w.nonFiles.includes(name) ? 'other' : 'file', size: 4, mtimeMs: 0, isLink: name in w.links } }
  })
  on('process.spawn', async function* ($, e, next) {
    w.spawned.push([...e.argv])
    const reviewer = e.argv[0] as Reviewer
    if (e.input !== undefined) w.inputs[reviewer] = e.input
    if (w.missing.includes(reviewer)) throw new Error(`spawn ${reviewer} ENOENT`)
    const { rawStdout, answer, stderr, code, hangMs } = w.children[reviewer]
    const stdout = rawStdout ?? (answer === undefined ? '' : { codex: events, claude: printEvents, agy: agyEvents }[reviewer](answer))
    if (e.cwd !== undefined) w.cwds[reviewer] = e.cwd
    if (hangMs !== undefined) {
      // A child that runs until killed: the wait ends with the stream.
      await Promise.race([
        w.clock.sleep(hangMs),
        new Promise((_, reject) => next.signal.addEventListener('abort', () => reject(new Error('killed')))),
      ])
    }
    if (stderr !== '') yield { stream: 'stderr' as const, text: stderr }
    // In two pieces, the cut mid-line, as a pipe hands it over.
    const cut = Math.floor(stdout.length / 2)
    if (stdout !== '') yield { stream: 'stdout' as const, text: stdout.slice(0, cut) }
    if (stdout !== '') yield { stream: 'stdout' as const, text: stdout.slice(cut) }
    return { value: { code, signal: null } }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, { key: 'engine' }, 'engine') as RenderElement
  })
  return w
}

/** How a reviewer is started on a diff. */
export const argvOf = (reviewer: Reviewer, scope: Scope, diff: { changed: string[]; patch: string } = { changed: [], patch: '' }) =>
  agentArgv(reviewAsk(reviewer, scope, '/p', { root: '/w/app', untracked: [], ...diff }, { brief: '', commits: '' }).ask)

export const START = { cwd: '/w/app', surface: 'terminal', isInteractive: true } as const

export const band = (surface: (typeof SURFACES)[number]) =>
  ({
    plugin: 'perf-review',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  }) as const

export const endTurn = ($: Engine) => $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })


/** Every reviewer does the same next. */
export const setChildren = (w: World, child: Child | Omit<Child, 'stderr' | 'code'>) => {
  const each = { stderr: '', code: 0, ...child }
  w.children = { claude: each, codex: each, agy: each }
}

export const pane = {
  plugin: 'perf-review',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'perf-review',
  viewport: { columns: 80, rows: 24 },
  props: { title: SAMPLE.title, isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

