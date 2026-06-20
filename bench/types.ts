export interface Probe {
  q: string
  expect: string
}

export interface SuccessCheck {
  type: 'contains'
  value: string
}

export interface BenchTask {
  id: string
  setupTranscript: string
  continuationPrompt: string
  successCheck: SuccessCheck
  probes: Probe[]
}

export type ModelFn = (prompt: string) => Promise<string>

export type JudgeFn = (
  question: string,
  expected: string,
  answer: string
) => Promise<boolean>

export type Arm = 'ceiling' | 'compact' | 'relay'

export interface ArmResult {
  arm: Arm
  objective: number
  probe: number
  combined: number
}

export interface TaskReport {
  id: string
  arms: ArmResult[]
}

export interface BenchReport {
  tasks: TaskReport[]
  summary: {
    ceiling: number
    compact: number
    relay: number
    relayFidelity: number
    compactFidelity: number
  }
}
