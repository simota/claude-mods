import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'

import { credentialCases, LEAKED } from './credential-cases'

// Property (4ef2ec7): what `devrouter up` prints and the exception its stream ends with are kept in
// the band's state, shown in toasts and on the band, and handed to Claude as context. A credential
// in that output, split across chunks at any point and preceded by enough text to be truncated,
// reaches none of them unmasked. The masker is applied before truncation, so a value cut short
// never escapes the pattern that would have matched it whole.
const ROOT = '/w/app'
const UP = { command: 'stack-up', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

type Chunk = { stream: 'stdout' | 'stderr'; text: string }
type World = { clock: MockClock; toasts: string[]; contexts: (readonly string[] | undefined)[]; kept: unknown[]; live: unknown[]; progress: Chunk[]; error?: string }

function world(on: On): World {
  const w: World = { clock: mock.clock(on, { now: 1_000 }), toasts: [], contexts: [], kept: [], live: [], progress: [] }
  mock.env(on, { HOME: '/h' })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: ROOT }) as never)
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', () => ({ value: { name: 'status' } }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', ($, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', ($, e) => {
    w.contexts.push(e.context)
    return { text: e.text, context: e.context }
  })
  on('state.set', ($, e, next) => {
    if (e.plugin === 'stack-dock') w.kept.push(e.value)
    if (e.plugin === 'stack-dock' && e.key === 'run') w.live.push(e.value)
    return next(e)
  })
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('fs.read', ($, e) => ({ deny: `ENOENT: ${e.path}` }))
  on('fs.exists', ($, e) => ({ value: [`${ROOT}/package.json`, `${ROOT}/pnpm-workspace.yaml`].includes(e.path) }) as never)
  on('http.fetch', () => ({ deny: 'connect ECONNREFUSED' }))
  on('process.run', ($, e) => {
    const argv = e.argv.join(' ')
    if (argv === 'git rev-parse --show-toplevel') return { value: { exitCode: 0, stdout: `${ROOT}\n`, stderr: '' } } as never
    if (argv === `devrouter doctor ${ROOT}`) return { value: { exitCode: 0, stdout: '[OK] docker: docker info OK\n[OK] discover: 2 services\n', stderr: '' } } as never
    return { value: { exitCode: 1, stdout: '', stderr: `unexpected: ${argv}` } } as never
  })
  on('process.spawn', async function* () {
    for (const chunk of w.progress) yield chunk
    if (w.error !== undefined) return { deny: w.error }
    return { value: { code: 1, signal: null } }
  })
  return w
}

const band = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'stack-dock',
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  }) as const

async function shown($: Engine): Promise<string> {
  const texts: string[] = []
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount(band(surface))
    texts.push(JSON.stringify(await ui.findAll({ type: 'Text' }).then(found => found.map(t => t.text))))
    await ui.unmount()
  }
  return texts.join('\n')
}

/** Split `text` at `cuts` positions drawn from `seed`, alternating no stream so each chunk continues the line. */
function chunks(text: string, stream: Chunk['stream'], seed: number): Chunk[] {
  const cuts = [...new Set(Array.from({ length: 3 }, (_, i) => ((seed * 7919 + i * 104_729) % Math.max(1, text.length - 1)) + 1))].sort((a, b) => a - b)
  return [0, ...cuts].map((from, i) => ({ stream, text: text.slice(from, [...cuts, text.length][i]) })).filter(c => c.text !== '')
}

describe('masking where stack-dock keeps startup output (property)', () => {
  for (const seed of [1, 2, 3]) {
    test(`no credential in startup output or its exception is kept, shown or handed on (seed ${seed})`, async ($, on) => {
      const w = world(on)
      await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
      const cases = credentialCases(seed, 12)
      for (const [i, line] of cases.entries()) {
        const stream = i % 2 === 0 ? 'stderr' : 'stdout'
        // Text long enough before the credential that a cut made before masking lands inside it.
        const lead = `${'x'.repeat(150 + ((seed * 31 + i * 17) % 60))} `
        w.progress = chunks(`${lead}${line}\n${line}`, stream, seed + i)
        w.error = i % 3 === 0 ? `startup stream failed ${cases[(i + 1) % cases.length]}` : undefined
        await $.command.run(UP as never)
        await w.clock.settle()
      }
      await $.prompt.submit({ text: 'next', origin: { kind: 'composer' }, wait: false })
      const seen = `${JSON.stringify(w.kept)}\n${w.toasts.join('\n')}\n${JSON.stringify(w.contexts)}\n${await shown($)}`
      expect(seen).toContain('***')
      expect(seen.match(LEAKED)?.[0]).toBeUndefined()
    })
  }

  // Property (5d5a52a): the live line under the band, the last line `up` printed, is masked. Short
  // lines, whole chunks and no exception, so neither truncation nor the failure path (4ef2ec7) is in play.
  for (const seed of [1, 2, 3]) {
    test(`no credential in a live progress line reaches the running state (seed ${seed})`, async ($, on) => {
      const w = world(on)
      await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
      for (const [i, line] of credentialCases(seed, 12).entries()) {
        w.progress = [{ stream: i % 2 === 0 ? 'stderr' : 'stdout', text: `${line}\n` }]
        w.error = undefined
        await $.command.run(UP as never)
        await w.clock.settle()
      }
      const live = JSON.stringify(w.live)
      expect(live).toContain('***')
      expect(live.match(LEAKED)?.[0]).toBeUndefined()
    })
  }
})
