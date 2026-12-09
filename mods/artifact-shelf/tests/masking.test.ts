import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { credentialCases, LEAKED } from './credential-cases'

// Properties (175995b, 4e95b56): the request an item answered and the command that made it are kept
// across sessions and shown, so a credential typed in a prompt or a command never reaches the store
// or the pane; items kept before masking existed are written back masked when the session starts.
const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const RUN = { command: 'shelf', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 220 } } as const

function world(on: On, store: Record<string, unknown>) {
  const files: Record<string, number> = {}
  let made = 0
  on('store.get', ($, e) => ({ value: store[e.key] }) as never)
  on('store.set', ($, e) => {
    store[e.key] = e.value
    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    delete store[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(store) }))
  mock.clock(on, { now: 100_000 })
  mock.env(on, { HOME: '/Users/me' })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 's1' }))
  on('session.repo', () => ({ value: { root: '/w', remote: null, internal: false, name: null } }))
  on('session.cwd', () => ({ value: '/w' }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('fs.stat', ($, e) => {
    const at = files[String(e.path)]
    if (at === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: 2048, mtimeMs: at, isLink: false } }
  })
  on('tool.call', () => {
    made += 1
    files[`/w/out-${made}.pdf`] = 100_000 + made
    return { result: {}, text: 'ok' }
  })
}

async function pane($: Engine) {
  await $.command.run(RUN)
  return $.ui.mount({
    plugin: 'artifact-shelf',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'artifact-shelf',
    props: { title: '成果物の棚', isFocused: true, bodyColumns: 220, placement: 'dock', scroll: { offset: 0, bodyRows: 200 }, view: {} },
  })
}

describe('masking where artifact-shelf keeps a request and a command (property)', () => {
  for (const seed of [1, 2, 3]) {
    test(`no secret typed in a request or a command reaches the store or the pane (seed ${seed})`, async ($, on) => {
      const store: Record<string, unknown> = {}
      world(on, store)
      await $.session.start(START)
      const requests = credentialCases(seed, 12)
      const commands = credentialCases(seed + 100, 12)
      for (const [i, request] of requests.entries()) {
        await $.prompt.submit({ text: request, origin: { kind: 'composer' }, wait: false })
        await $.tool.call({ tool: 'Bash', command: `pandoc a.md -o out-${i + 1}.pdf && ${commands[i]}` })
      }
      expect(JSON.stringify(store)).not.toMatch(LEAKED)
      // The cases did reach the shelf.
      expect(JSON.stringify(store)).toContain('***')
      const ui = await pane($)
      expect(await ui.find({ type: 'Text', text: LEAKED })).toBeUndefined()
      await ui.unmount()
    })

    test(`items kept before masking are written back masked when the session starts (seed ${seed})`, async ($, on) => {
      const lines = credentialCases(seed + 200, 8)
      const store: Record<string, unknown> = {
        'shelf:/w': lines.map((line, i) => ({ path: `/w/old-${i}.csv`, kind: 'data', size: 1, at: 1, tool: 'Bash', event: `Bash: ${line}`, purpose: line, sessionId: 's0' })),
      }
      world(on, store)
      await $.session.start(START)
      expect(JSON.stringify(store)).not.toMatch(LEAKED)
      expect(JSON.stringify(store)).toContain('old-0.csv')
    })
  }
})
