import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { LEAK, LEAKED } from './credential-cases'

// Property (be8c953): the page a browser call lands on is kept as the journey's current URL, stamped
// on every expectation Claude reports, persisted and shown. A secret in that URL (a password in the
// userinfo, a token in the query or the fragment), whether it comes from the navigate input or the
// page the tool reports, reaches none of them unmasked.
const START = { cwd: '/w', surface: 'terminal', isInteractive: true } as const
const run = (args: string) => ({ command: 'journey', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } }) as const

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a * 1_103_515_245 + 12_345) >>> 0
    return a / 4_294_967_296
  }
}

const PUBLIC = 'abcdefghijkmnoprstuvwxy0123456789'
function secretUrl(next: () => number): string {
  const value = () => `${Array.from({ length: 2 + Math.floor(next() * 4) }, () => PUBLIC[Math.floor(next() * PUBLIC.length)]).join('')}${LEAK}${'v'.repeat(1 + Math.floor(next() * 6))}`
  switch (Math.floor(next() * 4)) {
    case 0: return `https://me:${value()}@app.test/p/1?page=2`
    case 1: return `https://app.test/cb?access_token=${value()}&page=2`
    case 2: return `https://app.test/p?token=${value()}`
    default: return `https://app.test/login?password=${value()}&next=%2F`
  }
}

function world(on: On, url: () => string) {
  const w = { kept: [] as unknown[], copied: [] as string[] }
  const store = mock.store(on, {})
  mock.clock(on, { now: 1_000 })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', () => ({ value: { name: 'expect' } }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', ($, e) => {
    w.copied.push(e.text)
    return { value: { isCopied: true } } as never
  })
  on('state.set', ($, e, next) => {
    if (e.plugin === 'journey-trace') w.kept.push(e.value)
    return next(e)
  })
  on('tool.call', ($, e) => {
    const tool = String(e.tool)
    if (tool.endsWith('__navigate')) return { result: {}, text: `URL: ${url()}\nTitle: Shop` }
    return { result: {}, text: 'ok' }
  })
  return { w, store }
}

describe('masking where journey-trace keeps the page URL (property)', () => {
  for (const seed of [1, 2, 3]) {
    test(`no secret in a visited URL is kept, stamped on an expectation, persisted or shown (seed ${seed})`, async ($, on) => {
      const next = rng(seed)
      let reported = ''
      const { w, store } = world(on, () => reported)
      await $.session.start(START)
      await $.command.run(run('start login'))
      for (let i = 0; i < 12; i++) {
        const input = secretUrl(next)
        reported = next() < 0.5 ? input : secretUrl(next)
        await $.tool.call({ tool: 'mcp__claude-in-chrome__navigate', url: input, tabId: 1 } as never)
        await $.tool.call({ tool: 'mcp__journey-trace__expect', text: `page ${i} shows` } as never)
      }
      await $.command.run(run('md'))
      await $.command.run(run('stop'))
      const ui = await $.ui.mount({
        plugin: 'journey-trace',
        surface: 'terminal',
        component: 'Pane',
        requestId: 'journey-trace',
        props: { title: '操作の記録', isFocused: true, bodyColumns: 160, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
      })
      const pane = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
      await ui.unmount()
      const seen = `${JSON.stringify(w.kept)}\n${JSON.stringify(store)}\n${w.copied.join('\n')}\n${pane}`
      expect(seen).toContain('page=2')
      expect(seen.match(LEAKED)?.[0]).toBeUndefined()
    })
  }
})
