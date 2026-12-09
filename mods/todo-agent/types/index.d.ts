export type TodoItem = {
  id: string
  text: string
  project: string
  sessionId: string
  createdAt: number
  isDone: boolean
  /** When 完了 was pressed; absent on items done before 0.2.0, which 戻す does not list. */
  doneAt?: number
}

declare module 'claude-code' {
  interface PluginState {
    'todo-agent': {
      /** This project's open items, newest first. */
      open: TodoItem[]
      /** This project's items done through the pane, newest first, at most five. */
      recentDone: TodoItem[]
    }
  }
}
