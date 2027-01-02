// What sets perf-review apart from the other review mods, which share reviewers.ts and register.tsx.
import type { Opinion } from '../types'
import type { Lens } from './reviewers'

const AXES: Lens['axes'] = [
  { name: 'complexity', label: '計算量', look: 'nested scans, a linear lookup or sort inside a loop, quadratic string or array building, exponential recursion, backtracking regular expressions' },
  { name: 'io', label: 'I/O 往復', look: 'N+1 queries, a network, disk or process call per item, independent waits done one after another, missing batching or connection reuse' },
  { name: 'data', label: 'データ量', look: 'unbounded queries and lists, missing pagination or limits, filters and sorts no index serves, columns, rows or payloads fetched and not used' },
  { name: 'memory', label: 'メモリ', look: 'whole files or result sets held at once, caches and collections that only grow, listeners and timers never released, needless copies' },
  { name: 'concurrency', label: '並行性', look: 'an event loop or UI thread blocked, locks or transactions held across I/O, exhausted pools, unbounded parallelism, retries without backoff, cache stampedes' },
  { name: 'recompute', label: '再計算', look: 'the same value computed or fetched again, caches missed because the key or identity changes each time, eager work whose result is not used' },
  { name: 'client', label: '描画・起動', look: 'needless re-renders, layout thrashing, long lists drawn whole, bundle growth, work added to startup, a cold start or every hook and keystroke' },
  { name: 'regression', label: '退行', look: 'an index, cache, batch, limit, early exit, stream or memoisation the removed lines provided and the new code does not' },
]

const detailLines = (o: Opinion) => [`発生条件: ${o.trigger}`, `コスト: ${o.cost}`, `直し方: ${o.fix}`]

export const LENS: Lens = {
  name: 'perf-review',
  icon: '⚡',
  short: 'perf',
  title: '性能レビュー',
  unreviewedText: '性能未レビュー',
  cleanText: '性能の指摘なし',
  diffCommandText: '現在の差分の性能をレビューさせる',
  effort: 'high',
  timeoutMin: 30,
  axes: AXES,
  fields: ['trigger', 'cost', 'fix'],
  readFields: one => {
    const { trigger, cost, fix } = one
    const axis = AXES.find(({ name }) => name === one.axis)?.name
    return typeof trigger === 'string' && typeof cost === 'string' && typeof fix === 'string' && axis !== undefined ? { axis, trigger, cost, fix } : undefined
  },
  findingFields: lead => ({ axis: lead.axis }),
  axisOf: o => o.axis,
  detailLines,
  paneLines: o => [`${o.reviewer}: ${o.title}`, ...detailLines(o)],
  paneWrap: 'wrap',
  diffFields: () => ({}),
  isOffered: () => true,
  prompt: {
    brief: {
      readers: 'Performance reviewers',
      sections: [
        '## 目的と仕様: what the change is for and what it must do (behaviour, inputs, edge cases, constraints agreed).',
        '## 性能の前提: expected data volume, call frequency, concurrency, and latency, memory or cost budgets.',
        '## 意思決定: each decision taken, with its reason and the alternatives rejected.',
        '## 範囲外: what was deliberately left out or deferred.',
      ],
    },
    intent: 'Use this intent for the scale: the data volume, call frequency and budgets it states are what to judge the cost against; say so in trigger where you rely on it. A cost a decision accepted on purpose is not a finding by itself: report it only where it grows past what the decision weighed. Where the intent and the code disagree, the code is what runs.',
    task: [
      'Review performance only: time, I/O, memory, contention and load. Leave out correctness, security, style and design unless they are what makes the code slow.',
      'What a changed function costs depends on how often it runs and over how much data, so follow its callers up to the entry point (request, job, render, hook, command). The callers, loops, queries, schemas, indexes, limits and configuration around it count: the cost is often outside the changed lines.',
    ],
    rules: [
      'A candidate is a finding only if no existing limit, index, cache, batch or caller already bounds its size.',
      'Severity: high is a cost that grows faster than the data, or per item over a network or disk, on a path users or jobs hit at a size the code allows; medium is a measurable cost on such a path that stays proportional; low is a measurable cost on a rare path.',
      'Not findings: micro-optimisations with no measurable effect, cold paths over small fixed data, and sizes or frequencies the code and the intent give no sign of. Report a cost that was there before only where this change makes it worse or newly reachable. You have measured nothing: state no timings as if you had.',
    ],
    answer: [
      'Each finding names the file (repository-relative), the line in the new version, a severity (high, medium or low), its axis, a one-line title, trigger (the entry point, call path, frequency and data size that make it hurt, with where in the code each comes from), cost (how time, calls or memory grow with the size, such as 1 + N queries, against what is achievable) and fix (the smallest change that removes it, and what it trades away).',
      'Write title, trigger, cost, fix, coverage and summary in Japanese. An empty findings list is a valid answer. Do not modify any file.',
    ],
    fix: {
      reviewed: '性能の観点でレビュー',
      lines: [
        '各指摘は推測を含みます。直す前に測って確かめてください。指摘の規模を再現する計測（クエリ数・呼び出し回数・処理時間・メモリのうち効くもの）を先に実行して値を記録し、直した後に同じ条件で測り直して前後の値を報告します。既存のテストが通り、結果が変わらないことも確かめてください。回数や計算量のように安定して測れるものは回帰テストとして残し、環境で揺れる時間そのものはテストで固定しないでください。',
        '計測で差が出ない指摘は直さず、測った条件と値を添えて見送ってください。複数のレビュアーが挙げた指摘ほど確度は高めですが、どれも測ってから直してください。キャッシュや並列化を足すときは、無効化と上限も決めてください。',
      ],
    },
  },
}
