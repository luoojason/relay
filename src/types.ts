export interface TranscriptEvent {
  kind: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system'
  text?: string
  tool?: string
  input?: Record<string, unknown>
  result?: string
  isError?: boolean
  // tool_use block id, used to correlate a result back to its call
  id?: string
  // tool_result's reference to the tool_use it answers
  toolUseId?: string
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
  /** Truncated error output (stderr / tool_result text) captured when failed is true. */
  error?: string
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
  constraints: string[]
  turnCount: number
  /** Session goal extracted from the first substantial user message (>=15 words). */
  goal?: string
  /**
   * Most recent substantial user directive (>=10 words).
   * Unlike goal, this is updated whenever the user sends a new substantive
   * message so the brief always reflects the latest task intent.
   */
  nextStep?: string
}

export interface RelayState {
  lastOffset: number
  lastSummary: string
  updatedAt: string
  // The transcript path the offset was taken against. The offset is only
  // valid for this exact path; a different path resets the offset to 0.
  transcriptPath: string
}
