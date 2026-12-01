export type TaskKind = 'promised' | 'deferred' | 'error' | 'missed'
export type TaskStatus = 'todo' | 'doing' | 'done' | 'hold'
export type TaskSource = { sessionId: string; quote: string; at: number }
export type Task = {
  id: string
  title: string
  kind: TaskKind
  status: TaskStatus
  createdAt: number
  dueAt: number
  estimateHours: number
  sources: TaskSource[]
}

declare module 'claude-code' {
  interface PluginState {
    'mod-102': {
      tasks: Shaped<Task[]>
      selected: string | null
      isBusy: boolean
    }
  }
}
