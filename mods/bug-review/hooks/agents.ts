// How a mod talks to the three agent CLIs: which model each runs, how it is started read-only, how its output is
// read, and when its answer counts. Every mod that runs them holds this same file (scripts/copies.ts).

export type Agent = 'claude' | 'codex' | 'agy'

export const AGENTS: readonly Agent[] = ['claude', 'codex', 'agy']

/** The agents an option names, in their fixed order; none named, or none known, is all three. */
export const agentsOf = (option: unknown): Agent[] => {
  const named = typeof option === 'string' ? option.split(',').map(name => name.trim().toLowerCase()) : []
  const chosen = AGENTS.filter(agent => named.includes(agent))
  return chosen.length === 0 ? [...AGENTS] : chosen
}

export const names = (agents: readonly Agent[]) => agents.join('・')

export type Effort = 'medium' | 'high'

/** The model each agent runs on. The READMEs name these too; tests/agents.test.ts holds them together. */
export const modelOf = (agent: Agent, effort: Effort) => ({ claude: 'claude-opus-5-6', codex: 'gpt-6.3-astra', agy: `gemini-4-neon-${effort}` })[agent]

/** One question to one agent. */
export type Ask = {
  agent: Agent
  prompt: string
  /** The captured diff, when there is one: claude reads it on standard input, codex and agy after the prompt. */
  input?: string
  /** The same schema twice: codex and agy read the file, claude takes the value inline. */
  schema: { path: string; value: object }
  /** The repository the agent reads. */
  root: string
  /** The installed mod's folder; `agy/` in it is the workspace that defines agy's read-only agent. */
  pluginRoot: string
  /** That agent's name, in `agy/.agents/agents/`. */
  agyAgent: string
  effort: Effort
  /** The run may take place outside a git repository, which codex otherwise refuses. */
  isOutsideGitOk?: boolean
}

/**
 * Every agent reads the repository and writes nothing.
 * codex: `codex exec review` ignores `--output-schema` and answers in prose, so it runs a plain `exec` in its read-only sandbox.
 * claude: print mode with only the tools that read. An allow list such as `git diff` would still let
 * `git diff --output=<file>` write, and a person's settings may auto-allow commands.
 * agy: no flag removes its tools, so it runs as the read-only agent of the mod's own workspace, the repository added
 * beside it; with a tool that needs asking, its print-mode turn ends unanswered at the first such call, and with
 * `--mode plan` it stops at its plan.
 * `-p` comes last, so the prompt is never read as an option's value.
 */
export const agentArgv = ({ agent, prompt, input, schema, root, agyAgent, effort, isOutsideGitOk }: Ask): string[] => {
  const model = modelOf(agent, effort)
  const whole = input === undefined ? prompt : `${prompt}\n\n${input}`
  switch (agent) {
    case 'codex':
      return [
        ...['codex', 'exec', '--sandbox', 'read-only', ...(isOutsideGitOk === true ? ['--skip-git-repo-check'] : []), '--json', '--ephemeral'],
        ...['--output-schema', schema.path, '-m', model, '-c', `model_reasoning_effort="${effort}"`, whole],
      ]
    case 'claude':
      return [
        ...['claude', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--tools', 'Read,Grep,Glob'],
        // --tools leaves the person's MCP servers' tools; with no --mcp-config this keeps none.
        '--strict-mcp-config',
        // No user or project settings: their plugins and hooks would run around the child (one stops a dev stack on exit).
        ...['--setting-sources', ''],
        ...['--permission-mode', 'dontAsk', '--json-schema', JSON.stringify(schema.value), '--model', model, '--effort', effort, '-p', prompt],
      ]
    case 'agy':
      return [
        ...['agy', '--output-format', 'stream-json', '--json-schema', schema.path, '--agent', agyAgent, '--add-dir', root, '--sandbox'],
        ...['--model', model, '--effort', effort, '-p', whole],
      ]
  }
}

const encoder = new TextEncoder()
export const bytes = (text: string) => encoder.encode(text).length

/** The longest start of text within max UTF-8 bytes, never ending inside a surrogate pair. */
export const cutToBytes = (text: string, max: number) => {
  if (bytes(text) <= max) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (bytes(text.slice(0, mid)) <= max) low = mid
    else high = mid - 1
  }
  const code = text.charCodeAt(low - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? low - 1 : low)
}

const CUT = '…（ここで切りました）'

/** Text held to max bytes, saying so where it was cut. */
export const capped = (text: string, max: number) => (bytes(text) <= max ? text : `${cutToBytes(text, max - bytes(CUT))}${CUT}`)

/** Another's words quoted as data, in a fence that nothing inside can close. */
export const fenced = (text: string) => ['````text', text.replace(/`{4,}/g, '```'), '````'].join('\n')

// FNV-1a: it tells one diff, finding or label from another; it guards nothing.
export const hash = (text: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Splits streamed text into whole lines: a piece may end mid-line. flush reads a final record without a newline. */
export const lineSplitter = () => {
  let rest = ''
  const split = (text: string) => {
    const lines = (rest + text).split('\n')
    rest = lines.pop() ?? ''
    return lines.filter(line => line.trim() !== '')
  }
  split.flush = () => {
    const last = rest
    rest = ''
    return last.trim() === '' ? [] : [last]
  }
  return split
}

/** What one event says: progress, an answer, a diagnostic it may recover from, or a failure it cannot. */
export type Seen = { phase?: string; message?: string; failure?: string; error?: string; isComplete?: boolean; isNewTurn?: boolean }

const invalidEvent = (): Seen => ({ failure: 'CLI の出力が不正です（JSONL のイベントを読み取れません）' })
const unanswered = (): Seen => ({ failure: 'スキーマに沿った回答がありません' })

const shortCommand = (command: string) =>
  command.replace(/^\/bin\/\w+ -lc /, '').replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').slice(0, 60)

/** A tool call in a line: its name, and the first of these values that is text. */
const callText = (name: string, values: readonly unknown[]) => {
  const what = values.find(value => typeof value === 'string')
  return what === undefined ? name : `${name}: ${shortCommand(what)}`
}

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const parsed = (line: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(line)
    return isObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

type CodexEvent = { type?: string; item?: { type?: string; command?: string; text?: string }; error?: { message?: string }; message?: string }

/** What one JSONL event of `codex exec --json` says. */
export const readCodexEvent = (line: string): Seen => {
  const event = parsed(line) as CodexEvent | undefined
  if (event === undefined) return invalidEvent()
  const item = event.item
  if (event.type === 'turn.started') return { isNewTurn: true }
  if (event.type === 'turn.completed') return { isComplete: true }
  if (event.type === 'item.completed' && (!isObject(item) || typeof item.type !== 'string')) return invalidEvent()
  if (event.type === 'item.started' && item?.type === 'command_execution' && item.command !== undefined) {
    return { phase: `実行: ${shortCommand(item.command)}` }
  }
  if (event.type === 'item.completed' && item?.type === 'reasoning' && item.text !== undefined) {
    return { phase: item.text.replace(/\*\*/g, '').trim().slice(0, 60) }
  }
  if (event.type === 'item.completed' && item?.type === 'agent_message') {
    return typeof item.text === 'string' ? { message: item.text } : unanswered()
  }
  if (event.type === 'turn.failed') {
    return { failure: typeof event.error?.message === 'string' ? event.error.message : 'turn failed' }
  }
  if (event.type === 'error') {
    // Codex also emits these while reconnecting. Only a later completed turn proves recovery.
    return { error: typeof event.message === 'string' ? event.message : 'error' }
  }
  return {}
}

type Block = { type?: string; name?: string; input?: Record<string, unknown> }
type PrintEvent = { type?: string; subtype?: string; is_error?: boolean; result?: unknown; structured_output?: unknown; message?: { content?: Block[] } }

/** What one event of claude's `--output-format stream-json` says; the answer is in `structured_output`, else the result's text. */
export const readPrintEvent = (line: string): Seen => {
  const event = parsed(line) as PrintEvent | undefined
  if (event === undefined) return invalidEvent()
  if (event.type === 'assistant') {
    const use = (event.message?.content ?? []).filter(block => block.type === 'tool_use' && block.name !== 'StructuredOutput').pop()
    if (use?.name === undefined) return {}
    const input = use.input ?? {}
    return { phase: callText(use.name, [input.command, input.file_path, input.pattern, input.path]) }
  }
  if (event.type === 'result') {
    if (event.is_error === true || event.subtype !== 'success') {
      return { failure: typeof event.result === 'string' && event.result !== '' ? event.result : (typeof event.subtype === 'string' ? event.subtype : 'error') }
    }
    if (event.structured_output !== undefined && event.structured_output !== null) return { message: JSON.stringify(event.structured_output), isComplete: true }
    return typeof event.result === 'string' ? { message: event.result, isComplete: true } : unanswered()
  }
  return {}
}

type AgyEvent = {
  event?: string
  step_update?: { step_type?: string; state?: string; tool_name?: string; tool_info?: { parameters?: Record<string, unknown> } }
  result?: { status?: string; response?: string; structured_output?: unknown; denied_actions?: { display_name?: string }[] }
}

/** What one event of agy's `--output-format stream-json` says. In print mode agy ends its turn unanswered at the first action it would have to ask about. */
export const readAgyEvent = (line: string): Seen => {
  const event = parsed(line) as AgyEvent | undefined
  if (event === undefined) return invalidEvent()
  const step = event.step_update
  if (event.event === 'step_update' && step?.step_type === 'tool' && step.state === 'ACTIVE' && step.tool_name !== undefined) {
    const input = step.tool_info?.parameters ?? {}
    return { phase: callText(step.tool_name, [input.CommandLine, input.Path, input.Query, input.SearchPath]) }
  }
  if (event.event !== 'result') return {}
  const result = event.result
  if (!isObject(result)) return unanswered()
  if (result.status === 'SUCCESS' && result.structured_output !== undefined && result.structured_output !== null) {
    return { message: JSON.stringify(result.structured_output), isComplete: true }
  }
  const denied = (result.denied_actions ?? []).map(action => action.display_name).filter(name => name !== undefined)
  if (denied.length > 0) return { failure: `操作が拒否され、回答なしで終わりました（${denied.join('・')}）` }
  return result.status === 'SUCCESS' ? unanswered() : { failure: typeof result.status === 'string' ? result.status : 'error' }
}

const READ: Record<Agent, (line: string) => Seen> = { claude: readPrintEvent, codex: readCodexEvent, agy: readAgyEvent }

const LOGIN: Record<Agent, string> = {
  claude: 'claude のログインが必要（claude /login）',
  codex: 'codex login が必要',
  agy: 'agy のログインが必要',
}

const MISSING = /ENOENT|not found|no such file/i

/** Why one agent's run failed, in the words the band shows. */
export const failureText = (agent: Agent, stderr: string, failure: string | undefined, code: number | null) => {
  if (/not logged in|\blogin\b|401|unauthorized|invalid api key/i.test(`${failure ?? ''}\n${stderr}`)) return LOGIN[agent]
  const tail = (failure ?? stderr.trim().split('\n').slice(-1)[0] ?? '').trim()
  return tail === '' ? `${agent} が終了コード ${code ?? '?'} で終わりました` : tail.slice(0, 200)
}

/** Why an agent could not be started at all. */
export const startFailureText = (agent: Agent, err: unknown) => (MISSING.test(String(err)) ? `${agent} が見つかりません（PATH）` : String(err).slice(0, 200))

export const clockText = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

/** What ends one run early: 中止, or its time limit. Either kills the children still going and lets none start. */
export const runControl = (timeoutMin: number) => {
  const kills: (() => void)[] = []
  const control = {
    isCancelled: false,
    isTimedOut: false,
    timeoutText: `${timeoutMin}分で打ち切りました`,
    isOver: () => control.isCancelled || control.isTimedOut,
    onStop: (kill: () => void) => void kills.push(kill),
    cancel: () => {
      control.isCancelled = true
      for (const kill of kills) kill()
    },
    timeOut: () => {
      control.isTimedOut = true
      for (const kill of kills) kill()
    },
  }
  return control
}

export type RunControl = ReturnType<typeof runControl>

type Child = AsyncIterable<{ stream: 'stdout' | 'stderr'; text: string }> & {
  return(value: never): Promise<unknown>
  result: Promise<{ code: number | null }>
}

/** The process boundary of the host, as much of it as an agent needs. */
export type AgentHost = { process: { spawn(init: { argv: string[]; cwd?: string; input?: string }): Child } }

export type Answer = { message: string } | { error: string }

/**
 * One agent's child, from spawn to its answer or why there is none. An answer counts only after a completion event for
 * the turn that gave it, no failure event, and process exit zero; an earlier answer never stands in for a failed turn.
 */
export async function askAgent($: AgentHost, ask: Ask, control: RunControl, onPhase: (phase: string) => Promise<unknown>): Promise<Answer> {
  const { agent, input, root, pluginRoot } = ask
  const split = lineSplitter()
  let message: string | undefined
  let failure: string | undefined
  let pendingError: string | undefined
  let isComplete = false
  let stderr = ''
  let code: number | null = null
  const observe = async (line: string) => {
    const seen = READ[agent](line)
    if (seen.isNewTurn) message = undefined
    message = seen.message ?? message
    pendingError = seen.error ?? pendingError
    failure = seen.failure ?? failure
    // Whatever follows a completion, other than progress, has to be completed in its turn.
    if (seen.isNewTurn || seen.message !== undefined || seen.error !== undefined || seen.failure !== undefined) isComplete = false
    if (seen.isComplete) {
      isComplete = true
      pendingError = undefined
    }
    if (seen.phase !== undefined) await onPhase(seen.phase)
  }
  try {
    if (control.isOver()) throw new Error('stopped before start')
    const argv = agentArgv(ask)
    // At the root, where the paths it is handed start, though the session may sit below it; agy in the mod's workspace.
    const stream = $.process.spawn(agent === 'claude' && input !== undefined ? { argv, input, cwd: root } : { argv, cwd: agent === 'agy' ? `${pluginRoot}/agy` : root })
    control.onStop(() => void stream.return(undefined as never))
    for await (const chunk of stream) {
      if (chunk.stream === 'stderr') stderr = (stderr + chunk.text).slice(-4000)
      else for (const line of split(chunk.text)) await observe(line)
    }
    for (const line of split.flush()) await observe(line)
    code = (await stream.result).code
  } catch (err) {
    return { error: control.isTimedOut ? control.timeoutText : startFailureText(agent, err) }
  }
  if (control.isTimedOut) return { error: control.timeoutText }
  if (code !== 0 || message === undefined || failure !== undefined || !isComplete) {
    return { error: failureText(agent, stderr, failure ?? pendingError ?? (code === 0 && !isComplete ? '回答の完了を確認できません' : undefined), code) }
  }
  return { message }
}
