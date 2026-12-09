import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { credentialCases, LEAKED } from './credential-cases'

// Property (c716291): an error line is kept across sessions and shown, so whatever credential a
// failed command printed is masked before it is kept, toasted or drawn. Each case is a failed Bash
// call whose output and command carry a credential in a documented form (credential-cases.ts).
const START = { cwd: '/Users/someone/repos/app', surface: 'terminal', isInteractive: true } as const
const RUN = { command: 'zukan', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as const

function world(on: On, outputs: string[]) {
  const seen = { store: {} as Record<string, unknown>, toasts: [] as string[] }
  mock.clock(on, { now: Date.UTC(2026, 9, 14, 4, 30) })
  on('store.get', ($, e) => ({ value: seen.store[e.key] }) as never)
  on('store.set', ($, e) => {
    seen.store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.repo', () => ({ value: { root: '/Users/someone/repos/app', remote: null, internal: false, name: null } }))
  on('session.cwd', () => ({ value: '/Users/someone/repos/app' }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('tool.call', { tool: 'Bash' }, () => {
    const text = outputs.shift() ?? 'ok'
    return { result: { stdout: '', stderr: text, interrupted: false }, text, isError: true }
  })
  return seen
}

describe('masking where zukan keeps and shows an error (property)', () => {
  for (const seed of [1, 2, 3]) {
    test(`no secret from a failed command reaches the store, a toast or the pane (seed ${seed})`, async ($, on) => {
      const lines = credentialCases(seed, 30)
      const outputs = lines.map((line, i) => `step ${i}\nfatal: ${line}`)
      const seen = world(on, [...outputs])
      await $.session.start(START)
      for (const [i, line] of lines.entries()) await $.tool.call({ tool: 'Bash', command: `deploy-${i} ${line}` })
      expect(JSON.stringify(seen.store)).not.toMatch(LEAKED)
      expect(seen.toasts.join('\n')).not.toMatch(LEAKED)
      await $.command.run({ ...RUN, args: '' })
      const ui = await $.ui.mount({
        plugin: 'zukan',
        surface: 'terminal',
        component: 'Pane',
        requestId: 'zukan',
        props: { title: 'エラー図鑑', isFocused: true, bodyColumns: 200, placement: 'dock', scroll: { offset: 0, bodyRows: 200 }, view: {} },
      })
      expect(await ui.find({ type: 'Text', text: LEAKED })).toBeUndefined()
      // The cases did reach the book: masked lines, not nothing.
      expect(JSON.stringify(seen.store)).toContain('***')
      await ui.unmount()
    })
  }
})
