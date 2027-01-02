// What sets ux-review apart from the other review mods, which share reviewers.ts and register.tsx.
import type { Opinion } from '../types'
import type { Lens, Said } from './reviewers'

const AXES: Lens['axes'] = [
  { name: 'flow', label: '導線・操作', look: 'the steps to finish the task, an unclear or competing primary action, dead ends, no way back or to undo, destructive actions with no confirmation, hidden or undiscoverable controls' },
  { name: 'hierarchy', label: '情報設計・視覚階層', look: 'what the eye meets first against what matters most, headings, grouping and order, density, emphasis spent on secondary things' },
  { name: 'layout', label: 'レイアウト・レスポンシブ', look: 'narrow and wide viewports, overflow, clipping and truncation, long words and long lists, fixed sizes, zoom and large text, safe areas, layout shift' },
  { name: 'consistency', label: '一貫性', look: "colours, spacing, type and radii outside the repository's tokens, an existing component rebuilt, the same action looking or behaving differently on another screen, platform conventions broken" },
  { name: 'states', label: '状態', look: 'loading, empty, error, partial, disabled, offline, no permission, one item and very many items; a state the code can reach with nothing designed for it' },
  { name: 'feedback', label: 'フィードバック・フォーム', look: 'no response to a press, double submission, validation too early or too late, errors away from their field, typed input lost, success never shown, waits with no progress' },
  { name: 'accessibility', label: 'アクセシビリティ', look: 'semantics and roles, names for controls and images, keyboard reach and order, focus kept visible and returned, contrast computed from the colour values, colour as the only signal, target size, reduced motion' },
  { name: 'copy', label: '文言・多言語', look: 'labels that do not say what happens, jargon and internal terms, one thing under two names, errors with no next step, tone, untranslated or hard-coded text, dates, numbers and plurals, text growing in translation' },
]

const UI_FILE = /\.(?:tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less|styl|swift|kt|dart|xaml|storyboard|xib|erb|haml|slim|hbs|ejs|pug|twig|blade\.php|cshtml|razor|strings|xcstrings)$/i

export const isUiFile = (path: string) => UI_FILE.test(path)

const NEAR = 3
const SAME_PROBLEM = 0.24

const wordingOf = (o: Pick<Opinion, 'title' | 'situation' | 'impact' | 'fix'>) => {
  const text = [o.title, o.situation, o.impact, o.fix].join('').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
  return new Set(Array.from({ length: Math.max(0, text.length - 1) }, (_, i) => text.slice(i, i + 2)))
}

const likeness = (a: ReadonlySet<string>, b: ReadonlySet<string>) => (2 * [...a].filter(pair => b.has(pair)).length) / Math.max(1, a.size + b.size)

/**
 * One group per problem. One screen's code holds several problems on neighbouring lines, so besides their place (the
 * same file, within NEAR lines) opinions are joined by how alike their wording is, the most alike first.
 */
const byWording = (all: readonly Said[]): Said[][] => {
  const said = all.map(one => ({ one, wording: wordingOf(one.opinion) }))
  const pairs = said
    .flatMap((a, i) =>
      said
        .slice(i + 1)
        .filter(b => a.one.file === b.one.file && a.one.opinion.reviewer !== b.one.opinion.reviewer && Math.abs(a.one.opinion.line - b.one.opinion.line) <= NEAR)
        .map(b => ({ a: a.one, b: b.one, score: likeness(a.wording, b.wording) })),
    )
    .filter(pair => pair.score >= SAME_PROBLEM)
    .sort((x, y) => y.score - x.score)
  const groupOf = new Map(all.map(one => [one, [one]]))
  for (const { a, b } of pairs) {
    const [into, from] = [groupOf.get(a)!, groupOf.get(b)!]
    if (into === from || into.some(x => from.some(y => x.opinion.reviewer === y.opinion.reviewer))) continue
    into.push(...from)
    for (const one of from) groupOf.set(one, into)
  }
  return [...new Set(groupOf.values())]
}

const detailLines = (o: Opinion) => [`状況: ${o.situation}`, `影響: ${o.impact}`, `直し方: ${o.fix}`]

export const LENS: Lens = {
  name: 'ux-review',
  icon: '🎨',
  short: 'ux',
  title: 'UX レビュー',
  unreviewedText: 'UX 未レビュー',
  cleanText: 'UX の指摘なし',
  diffCommandText: '現在の差分の UX をレビューさせる',
  effort: 'high',
  timeoutMin: 30,
  axes: AXES,
  fields: ['situation', 'impact', 'fix'],
  readFields: one => {
    const { situation, impact, fix } = one
    const axis = AXES.find(({ name }) => name === one.axis)?.name
    return typeof situation === 'string' && typeof impact === 'string' && typeof fix === 'string' && axis !== undefined ? { axis, situation, impact, fix } : undefined
  },
  findingFields: lead => ({ axis: lead.axis }),
  axisOf: o => o.axis,
  detailLines,
  paneLines: o => [`${o.reviewer}: ${o.title}`, ...detailLines(o)],
  paneWrap: 'wrap',
  group: byWording,
  diffFields: paths => ({ isUi: paths.some(isUiFile) }),
  isOffered: now => now.isUi,
  prompt: {
    brief: {
      readers: 'Design and UX reviewers',
      sections: [
        '## 目的と仕様: what the change is for and what it must do (behaviour, inputs, edge cases, constraints agreed).',
        '## 利用者と画面: who uses it, on which screens and devices, the main task, and the design references or constraints agreed.',
        '## 意思決定: each decision taken, with its reason and the alternatives rejected.',
        '## 範囲外: what was deliberately left out or deferred.',
      ],
    },
    intent: 'Use this intent for the people and the task: the users, screens and references it states are what to judge the design against; say so in situation where you rely on it. A design choice a decision made on purpose is not a finding by itself: report it only where it fails someone the decision did not weigh. Where the intent and the code disagree, the code is what runs.',
    task: [
      'Review design and user experience only: what a person sees, understands and can do. Leave out correctness, security, performance and code style unless the person using the screen feels them.',
      'Judge each changed screen, component, style or text where it is used and for who reaches it: the route or parent, the props and data it is given, the states it can be in. Read the design tokens, theme, shared components and sibling screens around it: they are the standard this change is held to.',
      'The main task has to work for a first-time user, a returning one, one on a small touch screen, and one with only a keyboard and a screen reader, also when it fails or is slow.',
      'A label, state, confirmation, focus handling or way out that the removed lines provided and the new code does not is a finding.',
    ],
    rules: [
      'A candidate is a finding only if no parent, shared component, global style or platform default already handles it.',
      'Severity: high stops a person from finishing the task, loses their work, or shuts out keyboard or assistive-technology users; medium misleads, slows or makes errors likely on a common path; low is a visible flaw on a rare path or in polish.',
      'Not findings: taste with nothing behind it (name the repository pattern, the published guideline or the concrete failure), a redesign beyond this change, and features nobody asked for. Report a problem that was there before only where this change makes it worse or newly reachable. You have only read code and seen no rendered screen: where a judgement depends on the rendering, say so in situation.',
    ],
    answer: [
      'Each finding names the file (repository-relative), the line in the new version, a severity (high, medium or low), its axis, a one-line title, situation (the screen, the state, the viewport or input method and the steps that lead there, with where in the code each comes from), impact (what the person sees or cannot do, and the pattern, guideline or failure that makes it a problem) and fix (the smallest change that solves it, using the tokens and components the repository already has).',
      'Write title, situation, impact, fix, coverage and summary in Japanese. An empty findings list is a valid answer. Do not modify any file.',
    ],
    fix: {
      reviewed: 'デザイン・UX の観点でレビュー',
      lines: [
        '各指摘はコードだけを読んだ推測を含みます。直す前に実際の画面で確かめてください。指摘の状況（画面・状態・画面幅・操作方法）を再現して表示や操作を記録し、直した後に同じ条件で見比べます。画面を動かせないときは、確かめられなかったと明記してください。キーボード操作・ラベル・状態の表示のように自動で確かめられるものは、回帰テストとして残してください。',
        '画面で再現しない指摘は直さず、試した条件を添えて見送ってください。複数のレビュアーが挙げた指摘ほど確度は高めですが、どれも確かめてから直してください。直すときはリポジトリ既存のトークンとコンポーネントを使い、指摘の範囲を超えて画面を作り変えないでください。',
      ],
    },
  },
}
