// What the mods that run the agent CLIs share: agents.ts (the CLIs themselves) and target.ts (what a press covers).
// Every mod holds the same copy (scripts/copies.ts), so bug-review's stands for all of them here.
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { AGENTS, agentArgv, agentsOf, askAgent, cutToBytes, modelOf, readAgyEvent, readCodexEvent, readPrintEvent, runControl } from '../mods/bug-review/hooks/agents'
import type { Agent, AgentHost, Ask } from '../mods/bug-review/hooks/agents'
import { MAX_INPUT, SCHEMA as BUG } from '../mods/bug-review/hooks/reviewers'
import { commitsOf, diffInput, targetOf } from '../mods/bug-review/hooks/target'
import { SCHEMAS as DEBATE } from '../mods/defense-debate/hooks/debate'
import { SCHEMAS as DUEL } from '../mods/design-duel/hooks/duel'
import { SCHEMA as PERF } from '../mods/perf-review/hooks/reviewers'
import { SCHEMA as UX } from '../mods/ux-review/hooks/reviewers'
import { repository } from './repository'

const repo = resolve(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(repo, path), 'utf8')
const asking = readdirSync(join(repo, 'mods')).filter(mod => existsSync(join(repo, 'mods', mod, 'hooks/agents.ts'))).sort()
const sizeOf = (text: string) => new TextEncoder().encode(text).length

describe('what the mods ship beside the code', () => {
  test('the READMEs name the models the agents run on, and no other of the same families', () => {
    const models = AGENTS.map(agent => modelOf(agent, 'medium'))
    const family = new RegExp(`\\b(?:${models.map(model => /^(?:claude-)?[a-z]+-/.exec(model)![0]).join('|')})[\\w.-]*\\w`, 'g')
    for (const file of ['README.md', 'README.ja.md']) {
      expect([file, ...[...new Set(read(file).match(family))].sort()]).toEqual([file, ...[...models].sort()])
    }
  })

  test('each schema file codex and agy read is the schema claude takes inline', () => {
    const inline: Record<string, Record<string, object>> = { 'bug-review': { schema: BUG }, 'perf-review': { schema: PERF }, 'ux-review': { schema: UX }, 'design-duel': DUEL, 'defense-debate': DEBATE }
    expect(Object.keys(inline).sort()).toEqual(asking)
    for (const [mod, schemas] of Object.entries(inline)) {
      const files = readdirSync(join(repo, 'mods', mod, 'hooks')).filter(file => file.endsWith('schema.json')).map(file => file.replace(/\.?schema\.json$/, '') || 'schema')
      expect([mod, ...files.sort()]).toEqual([mod, ...Object.keys(schemas).sort()])
      for (const [name, schema] of Object.entries(schemas)) {
        expect(JSON.parse(read(`mods/${mod}/hooks/${name === 'schema' ? '' : `${name}.`}schema.json`))).toEqual(schema)
      }
    }
  })

  test('each mod defines the agy agent it asks for', () => {
    for (const mod of asking) {
      const agent = mod.replaceAll('-', '_')
      expect(read(`mods/${mod}/agy/.agents/agents/${agent}/agent.md`)).toContain(`\nname: ${agent}\n`)
    }
  })
})

const ask = (agent: Agent, over: Partial<Ask> = {}): Ask => ({
  agent,
  prompt: 'P',
  schema: { path: '/p/hooks/schema.json', value: { type: 'object' } },
  root: '/w/app',
  pluginRoot: '/p',
  agyAgent: 'a_mod',
  effort: 'high',
  ...over,
})

describe('agents', () => {
  test('the option keeps the known names in a fixed order; none known is all three', () => {
    expect(agentsOf('agy, Codex')).toEqual(['codex', 'agy'])
    expect(agentsOf('gemini')).toEqual(['claude', 'codex', 'agy'])
    expect(agentsOf(undefined)).toEqual(['claude', 'codex', 'agy'])
  })

  test('the prompt is the last argument, with the diff after it for those that read none on standard input', () => {
    expect(agentArgv(ask('claude', { input: 'DIFF' })).slice(-2)).toEqual(['-p', 'P'])
    expect(agentArgv(ask('codex', { input: 'DIFF' })).at(-1)).toBe('P\n\nDIFF')
    expect(agentArgv(ask('agy', { input: 'DIFF' })).slice(-2)).toEqual(['-p', 'P\n\nDIFF'])
    for (const agent of AGENTS) expect(agentArgv(ask(agent)).at(-1)).toBe('P')
  })

  test('only codex needs leave to run outside a git repository', () => {
    for (const agent of AGENTS) {
      const extra = agentArgv(ask(agent, { isOutsideGitOk: true })).filter(arg => !agentArgv(ask(agent)).includes(arg))
      expect(extra).toEqual(agent === 'codex' ? ['--skip-git-repo-check'] : [])
    }
  })

  test('a cut never ends inside a character', () => {
    expect(cutToBytes('a😀b', 3)).toBe('a')
    expect(cutToBytes('日本', 4)).toBe('日')
  })

  test('reads progress, the message and failure from codex events', () => {
    expect(readCodexEvent(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: "/bin/zsh -lc 'git diff'" } })).phase).toBe('実行: git diff')
    expect(readCodexEvent(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } })).failure).toBe('boom')
    // A malformed record could be a truncated failure after an otherwise valid answer.
    expect(readCodexEvent('not json').failure).toBeDefined()
  })

  test('reads progress, the schema-held answer and failure from print-mode events', () => {
    expect(readPrintEvent(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'm.tsx' } }] } })).phase).toBe('Read: m.tsx')
    // The answer itself is a tool use too, and is not progress.
    expect(readPrintEvent(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'StructuredOutput', input: {} }] } }))).toEqual({})
    expect(readPrintEvent(JSON.stringify({ type: 'result', subtype: 'success', result: 'x', structured_output: { findings: [], summary: '' } })).message).toBe('{"findings":[],"summary":""}')
    expect(readPrintEvent(JSON.stringify({ type: 'result', subtype: 'success', result: '{"a":1}' })).message).toBe('{"a":1}')
    expect(readPrintEvent(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true })).failure).toBe('error_max_turns')
    expect(readPrintEvent(JSON.stringify({ type: 'result', subtype: 'success', result: '{"a":1}', structured_output: null })).message).toBe('{"a":1}')
    expect(readPrintEvent('not json').failure).toBeDefined()
  })

  test('reads progress, the answer and an unanswered end from agy events', () => {
    const step = { event: 'step_update', step_update: { state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { parameters: { Path: 'm.tsx' } } } }
    expect(readAgyEvent(JSON.stringify(step)).phase).toBe('read_file: m.tsx')
    expect(readAgyEvent(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '前置き\n{}', structured_output: { findings: [], summary: '' } } })).message).toBe('{"findings":[],"summary":""}')
    // A refused action ends the turn with only the preamble said.
    expect(readAgyEvent(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '調べます。', denied_actions: [{ action: 'write_file', display_name: 'WriteFile' }] } })).failure).toContain('WriteFile')
    expect(readAgyEvent(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '調べます。' } })).failure).toBe('スキーマに沿った回答がありません')
  })
})

/** A host whose one child prints these lines and exits with this code, or runs until it is stopped. */
function host(lines: readonly object[], code = 0, isHanging = false) {
  const spawned: { argv: string[]; cwd?: string; input?: string }[] = []
  let stop = () => {}
  const stopped = new Promise<void>(done => (stop = done))
  const $: AgentHost = {
    process: {
      spawn: init => {
        spawned.push(init)
        const chunks = (async function* () {
          for (const line of lines) yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` }
          if (isHanging) await stopped
        })()
        return { [Symbol.asyncIterator]: () => chunks, return: async () => stop(), result: Promise.resolve({ code }) }
      },
    },
  }
  return { $, spawned }
}

const said = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } })
const done = { type: 'turn.completed' }
const quiet = async () => {}

describe('asking an agent', () => {
  test('claude gets the diff on standard input at the root; agy starts in the mod’s workspace', async () => {
    for (const [agent, started] of [['claude', { cwd: '/w/app', input: 'DIFF' }], ['codex', { cwd: '/w/app' }], ['agy', { cwd: '/p/agy' }]] as const) {
      const { $, spawned } = host([])
      const one = ask(agent, { input: 'DIFF' })
      await askAgent($, one, runControl(1), quiet)
      expect(spawned).toEqual([{ argv: agentArgv(one), ...started }])
    }
  })

  test('an answer counts only when its own turn completed and the process exited zero', async () => {
    const answer = async (lines: object[], code = 0) => askAgent(host(lines, code).$, ask('codex'), runControl(1), quiet)
    expect(await answer([said('A'), done])).toEqual({ message: 'A' })
    expect(await answer([said('A')])).toEqual({ error: '回答の完了を確認できません' })
    expect(await answer([said('A'), done], 3)).toEqual({ error: 'codex が終了コード 3 で終わりました' })
    expect(await answer([said('A'), done, { type: 'turn.started' }, done])).toHaveProperty('error')
    // A reconnect that a completed turn follows was recovered from; a failed turn was not.
    expect(await answer([{ type: 'error', message: 'reconnecting' }, said('B'), done])).toEqual({ message: 'B' })
    expect(await answer([said('A'), done, { type: 'turn.failed', error: { message: 'boom' } }])).toEqual({ error: 'boom' })
  })

  test('the time limit and 中止 stop a running child, and let none start after them', async () => {
    for (const end of ['timeOut', 'cancel'] as const) {
      const control = runControl(7)
      const running = host([said('A'), done], 0, true)
      const answer = askAgent(running.$, ask('codex'), control, quiet)
      await Bun.sleep(0)
      control[end]()
      const late = host([said('A'), done])
      expect(await askAgent(late.$, ask('codex'), control, quiet)).toHaveProperty('error')
      expect(late.spawned).toEqual([])
      if (end === 'timeOut') expect(await answer).toEqual({ error: '7分で打ち切りました' })
      else await answer
    }
  })
})

describe('target', () => {
  test('a cut diff still names every changed file, says it was cut, and fits the bytes', () => {
    const { text, isCut } = diffInput({ changed: ['a.ts', 'z.ts'], patch: `${'+x\n'.repeat(200_000)}+last`, untracked: ['new.ts'] }, 300_000)
    expect(isCut).toBe(true)
    expect(text).toContain('Changed files:\na.ts\nz.ts')
    expect(text).toContain('cut here')
    expect(text).not.toContain('+last')
    expect(text).toContain('Untracked files:\nnew.ts')
    expect(sizeOf(text)).toBeLessThanOrEqual(300_000)
    expect(diffInput({ changed: ['a.ts'], patch: '+x\n', untracked: [] }, 300_000).isCut).toBe(false)
  })

  test('agy\u2019s diff fits one Linux argument even in three-byte characters, and file lists alone cannot overflow it', () => {
    // 128 KiB is Linux's limit for one argument; the prompt around the diff is a few hundred bytes.
    const japanese = diffInput({ changed: ['a.ts'], patch: '+日本語の行\n'.repeat(50_000), untracked: [] }, MAX_INPUT.agy)
    expect(sizeOf(japanese.text)).toBeLessThanOrEqual(MAX_INPUT.agy)
    expect(MAX_INPUT.agy).toBeLessThan(128 * 1024 - 4096)
    const many = diffInput({ changed: Array.from({ length: 20_000 }, (_, i) => `src/file${i}.ts`), patch: '+x\n', untracked: [] }, MAX_INPUT.agy)
    expect(many.isCut).toBe(true)
    expect(sizeOf(many.text)).toBeLessThanOrEqual(MAX_INPUT.agy)
  })

  /** A commit on the branch checked out now. */
  const commit = (at: { write(path: string, text: string): void; git(...argv: string[]): string }, file: string) => {
    at.write(file, `${file}\n`)
    at.git('add', '.')
    at.git('commit', '-qm', `add ${file}`)
  }

  test('a branch is measured from the branch it was cut from, not always the default one', () => repository(async at => {
    at.git('branch', '-M', 'main')
    at.git('checkout', '-qb', 'feat/base')
    commit(at, 'base.txt')
    at.git('checkout', '-qb', 'feat/top')
    commit(at, 'top.txt')
    at.write('root.txt', 'edited\n')
    const target = await targetOf(at.reader(), true)
    expect(target?.scope).toEqual({ kind: 'base', base: 'feat/base', mergeBase: at.git('rev-parse', 'feat/base').trim() })
    expect(target?.changes.changed).toEqual(['root.txt', 'top.txt'])
    expect(await commitsOf(at.reader(), target!.scope)).toEqual({ text: 'add top.txt', count: 1 })
  }))

  test('of the branches as near to the fork, the default one is the base', () => repository(async at => {
    at.git('branch', '-M', 'main')
    at.git('branch', 'another')
    at.git('checkout', '-qb', 'feat')
    commit(at, 'feat.txt')
    expect((await targetOf(at.reader(), true))?.scope).toMatchObject({ kind: 'base', base: 'main' })
  }))

  test('main measures what it has not pushed', () => repository(async at => {
    at.git('branch', '-M', 'main')
    at.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    commit(at, 'unpushed.txt')
    const target = await targetOf(at.reader(), true)
    expect(target?.scope).toMatchObject({ kind: 'base', base: 'origin/main' })
    expect(target?.changes.changed).toEqual(['unpushed.txt'])
  }))

  test('with no shared history the uncommitted changes alone; with none, nothing', () => repository(async at => {
    at.git('branch', '-M', 'main')
    at.git('checkout', '-q', '--orphan', 'fresh')
    at.git('commit', '-qm', 'another root')
    expect(await targetOf(at.reader(), true)).toBeNull()
    at.write('root.txt', 'edited\n')
    const target = await targetOf(at.reader(), true)
    expect(target?.scope).toEqual({ kind: 'uncommitted' })
    expect(target?.changes.changed).toEqual(['root.txt'])
    expect(await commitsOf(at.reader(), target!.scope)).toEqual({ text: '', count: 0 })
  }))

  test('the key changes with the content under it, not with a second look', () => repository(async at => {
    at.write('root.txt', 'one\n')
    const key = async () => (await targetOf(at.reader(), true))?.key
    const before = await key()
    expect(await key()).toBe(before)
    at.write('root.txt', 'two\n')
    expect(await key()).not.toBe(before)
  }))

  test('no commit yet is no target at first, and a failure once something was measured', () => repository(async at => {
    at.git('checkout', '-q', '--orphan', 'unborn')
    expect(await targetOf(at.reader(), true)).toBeNull()
    await expect(targetOf(at.reader(), false)).rejects.toThrow('HEAD')
  }))
})
