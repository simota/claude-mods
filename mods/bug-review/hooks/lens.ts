// What sets bug-review apart from the other review mods, which share reviewers.ts and register.tsx.
import type { Lens } from './reviewers'

export const LENS: Lens = {
  name: 'bug-review',
  icon: '🔍',
  short: 'bug',
  title: 'バグレビュー',
  unreviewedText: 'バグ未レビュー',
  cleanText: 'バグの指摘なし',
  diffCommandText: '現在の差分のバグをレビューさせる',
  effort: 'medium',
  timeoutMin: 15,
  axes: [],
  fields: ['body'],
  readFields: ({ body }) => (typeof body === 'string' ? { body } : undefined),
  findingFields: () => ({}),
  axisOf: () => undefined,
  detailLines: o => [o.body],
  paneLines: o => [`${o.reviewer}: ${o.body}`],
  paneWrap: 'truncate-end',
  diffFields: () => ({}),
  isOffered: () => true,
  prompt: {
    brief: {
      readers: 'Other reviewers',
      sections: [
        '## 目的と仕様: what the change is for and what it must do (behaviour, inputs, edge cases, constraints agreed).',
        '## 意思決定: each decision taken, with its reason and the alternatives rejected.',
        '## 範囲外: what was deliberately left out or deferred.',
      ],
    },
    intent: 'Review the change against this intent as well: code that does not do what the specification says, a case it names left unhandled, or a recorded decision the code breaks, is a defect; say which part of the intent it fails. A trade-off a decision chose on purpose is not a defect by itself: report it only where it causes a failure the decision did not weigh. Where the intent and the code disagree, the code is what runs.',
    task: [
      'Report defects only: correctness bugs, broken edge cases, security problems, and changes that break callers. No style nits.',
      'Not defects: over-engineering or YAGNI, design or naming preferences, missing abstractions, and failures that need an input or state the code shows cannot occur. Report every other defect you find, including ones you are unsure of: where you could not trace part of the path, say in body which part is unconfirmed. Each finding is reproduced before anything is fixed.',
    ],
    rules: [],
    answer: [
      'Each finding names the file (repository-relative), the line in the new version, a severity (high, medium or low), a one-line title and a short body giving the concrete input or state that triggers the failure, the code path it takes, and the wrong result.',
      'Write title, body and summary in Japanese. An empty findings list is a valid answer. Do not modify any file.',
    ],
    fix: {
      reviewed: 'レビュー',
      lines: [
        '各指摘は、直す前に実行して確かめてください。指摘の失敗を再現するテスト（書けなければコマンド）を先に作って失敗することを見てから直し、同じテストが通ることを確かめます。テストはそのまま回帰テストとして残してください。再現できない指摘は直さず、何を試して再現しなかったかを一言添えて見送ってください。複数のレビュアーが挙げた指摘ほど確度は高めですが、どれも再現してから直してください。',
      ],
    },
  },
}
