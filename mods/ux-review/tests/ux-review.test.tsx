// What ux-review alone does; what every review mod does is in review.test.tsx, and what its axes do in axes.test.tsx.
import { describe, expect, test } from 'claude-code/testing'

import { AGENTS } from '../hooks/agents'
import { isUiFile } from '../hooks/lens'
import { fixPrompt, mergeReviews, parseReview } from '../hooks/reviewers'
import { SAMPLE } from './sample'
import { START, answerOf, argvOf, band, pane, setChildren, world } from './world'

const FINDINGS = [
  { file: 'm.tsx', line: 5, severity: 'low', title: '余白が独自値', axis: 'consistency', situation: '設定画面', impact: '隣の画面と揃わない', fix: 'space-4 を使う' },
  { file: 'm.tsx', line: 4, severity: 'high', title: '失敗すると入力が消える', axis: 'feedback', situation: '保存に失敗した編集画面', impact: '書いた内容を失う', fix: '入力を保持する' },
]

describe('ux-review', () => {
  test('every reviewer is held to design and UX and to the standard behind a finding', () => {
    for (const reviewer of AGENTS) {
      const prompt = argvOf(reviewer, { kind: 'uncommitted' }).at(-1)!
      expect(prompt).toContain('Review design and user experience only')
      expect(prompt).toContain('they are the standard this change is held to')
      expect(prompt).toContain('Not findings: taste with nothing behind it')
    }
  })

  test('the pane gives each finding its situation, impact and fix, and each axis its count and what was checked', async ($, on) => {
    const w = world(on)
    setChildren(w, { answer: answerOf(FINDINGS) })
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    await ui.press({ key: 'review' })
    await w.clock.settle()
    expect((await ui.find({ type: 'Text', text: /失敗すると入力が消える/ }))?.text).toContain('high · フィードバック・フォーム · m.tsx:4')
    await ui.unmount()
    const view = await $.ui.mount(pane)
    expect(await view.findAll({ type: 'Text', text: /状況: 保存に失敗した編集画面/ })).toHaveLength(3)
    expect(await view.findAll({ type: 'Text', text: /影響: 書いた内容を失う/ })).toHaveLength(3)
    expect(await view.findAll({ type: 'Text', text: /直し方: 入力を保持する/ })).toHaveLength(3)
    expect(await view.find({ type: 'Text', text: 'フィードバック・フォーム（1件）' })).toBeDefined()
    expect(await view.find({ type: 'Text', text: '文言・多言語（0件）' })).toBeDefined()
    expect(await view.findAll({ type: 'Text', text: /幅 320 まで折り返す/ })).toHaveLength(3)
    await view.unmount()
  })

  test('the fix prompt has each finding seen on the real screen before and after, and one that does not show set aside', () => {
    const review = parseReview(answerOf([{ file: 'a', line: 1, severity: 'high', title: 'x', ...SAMPLE.detail('y') }]))
    const text = fixPrompt(mergeReviews([{ reviewer: 'claude', review }]), { kind: 'uncommitted' })
    expect(text).toContain('直す前に実際の画面で確かめてください')
    expect(text).toContain('同じ条件で見比べます')
    expect(text).toContain('画面で再現しない指摘は直さず')
  })

  test('different problems on the same lines stay apart, whatever order and axis each reviewer gave them', () => {
    const said = (line: number, axis: string, title: string, impact: string) => ({ file: 'Form.tsx', line, severity: 'high', axis, title, situation: '', impact, fix: '' })
    const review = (...findings: unknown[]) => parseReview(answerOf(findings))
    const merged = mergeReviews([
      {
        reviewer: 'claude',
        review: review(
          said(8, 'flow', 'アカウント削除が確認なしで実行される', '誤って押すと元に戻せない'),
          said(7, 'accessibility', '保存と削除をキーボードで操作できない', 'フォーカスが移らない'),
          said(7, 'feedback', '保存中の表示がなく連打できる', '保存が重複して送られる'),
        ),
      },
      {
        reviewer: 'codex',
        review: review(
          said(7, 'accessibility', '保存と削除がキーボードで操作不能', 'フォーカスが移らず押せない'),
          said(7, 'states', '保存中の表示と連打の防止がない', '保存が重複して送られる'),
          said(8, 'flow', 'アカウント削除の確認がなくなった', '誤って押すと元に戻せない'),
        ),
      },
      { reviewer: 'agy', review: review(said(8, 'hierarchy', '主操作が目立たない', '押せる場所が見つからない')) },
    ])
    expect(merged.map(f => f.opinions.map(o => `${o.reviewer}: ${o.title}`))).toEqual([
      ['claude: アカウント削除が確認なしで実行される', 'codex: アカウント削除の確認がなくなった'],
      ['claude: 保存と削除をキーボードで操作できない', 'codex: 保存と削除がキーボードで操作不能'],
      ['claude: 保存中の表示がなく連打できる', 'codex: 保存中の表示と連打の防止がない'],
      ['agy: 主操作が目立たない'],
    ])
  })

  test('a diff with no UI file shows no band, yet /ux-diff reviews it and its result is shown', async ($, on) => {
    const w = world(on)
    w.changedFile = 'server/db.go'
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    expect(await ui.find({ type: 'Text', text: /🎨/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
    await $.command.run({ command: 'ux-diff', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 } })
    await w.clock.settle()
    expect(w.spawned).toHaveLength(3)
    expect(await ui.find({ type: 'Text', text: /ZeroDivisionError/ })).toBeDefined()
    await ui.unmount()
  })

  test('an untracked UI file beside a change with none brings the band', async ($, on) => {
    const w = world(on)
    w.changedFile = 'server/db.go'
    w.untracked = { 'Card.vue': 'card' }
    await $.session.start(START)
    const ui = await $.ui.mount(band('terminal'))
    expect(await ui.find({ type: 'Text', text: /UX 未レビュー/ })).toBeDefined()
    await ui.unmount()
  })

  test('knows the files that draw a screen', () => {
    for (const path of ['src/App.tsx', 'a/b.scss', 'Sources/HomeView.swift', 'views/show.blade.php', 'INDEX.HTML']) expect(isUiFile(path)).toBe(true)
    for (const path of ['src/db.ts', 'main.go', 'README.md', 'css/build.js', 'show.php']) expect(isUiFile(path)).toBe(false)
  })
})
