export interface TranscriptEvent {
  kind: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system'
  text?: string
  tool?: string
  input?: Record<string, unknown>
  result?: string
  isError?: boolean
}

export interface FileTouch {
  path: string
  ops: string[]
  order: number
}

export interface ChangeRecord {
  file: string
  anchor: string
  change: string
}

export interface CommandRecord {
  cmd: string
  kind: 'test' | 'build' | 'install' | 'vcs' | 'other'
  failed: boolean
}

export interface Todo {
  content: string
  status: string
}

export interface Facts {
  files: FileTouch[]
  changes: ChangeRecord[]
  commands: CommandRecord[]
  errors: string[]
  todos: Todo[]
  branch?: string
  cwd?: string
  constraints: string[]
  turnCount: number
}

export interface RelayState {
  lastOffset: number
  lastSummary: string
  updatedAt: string
}
