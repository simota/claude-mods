export type Severity = 'high' | 'medium' | 'low'

export type Reviewer = 'claude' | 'codex' | 'agy'

export type Axis = 'flow' | 'hierarchy' | 'layout' | 'consistency' | 'states' | 'feedback' | 'accessibility' | 'copy'

export type Coverage = Record<Axis, string>

export type Opinion = {
  reviewer: Reviewer
  line: number
  severity: Severity
  axis: Axis
  title: string
  situation: string
  impact: string
  fix: string
}

export type Finding = { id: string; file: string; line: number; severity: Severity; axis: Axis; title: string; opinions: Opinion[] }

export type Scope = { kind: 'uncommitted' } | { kind: 'base'; base: string; mergeBase: string }

export type Diff = { key: string; scope: Scope; files: number; insertions: number; deletions: number; isUi: boolean }

export type Lane = { reviewer: Reviewer; state: 'running' | 'done' | 'failed'; phase: string }

export type Run = { key: string; startedAt: number; elapsedS: number; lanes: Lane[] }

export type IntentNote = { brief: string; briefSkipped: string | null; commits: number }

export type Result = {
  key: string
  scope: Scope
  findings: Finding[]
  reviews: { reviewer: Reviewer; summary: string; count: number; isCut: boolean; coverage: Coverage }[]
  failures: { reviewer: Reviewer; error: string }[]
  intent: IntentNote
  finishedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'ux-review': {
      diff: Diff | null
      run: Run | null
      result: Result | null
      error: string | null
      measurementError: string | null
      dismissed: string[]
      hiddenFor: string | null
    }
  }
}
