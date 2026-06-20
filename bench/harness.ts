import { buildArmContext } from './arms.js'
import { scoreObjective, scoreProbes, combine, fidelity } from './score.js'
import type {
  Arm,
  ArmResult,
  BenchReport,
  BenchTask,
  JudgeFn,
  ModelFn,
  TaskReport,
} from './types.js'

export interface HarnessDeps {
  model: ModelFn
  judge: JudgeFn
  readTranscript: (path: string) => Promise<string>
}

const ARMS: Arm[] = ['ceiling', 'compact', 'relay']

export async function runArm(
  task: BenchTask,
  arm: Arm,
  deps: HarnessDeps
): Promise<ArmResult> {
  const jsonl = await deps.readTranscript(task.setupTranscript)
  const context = await buildArmContext(arm, jsonl, deps.model)

  const continuation = await deps.model(
    context + '\n\n' + task.continuationPrompt
  )
  const objective = scoreObjective(continuation, task.successCheck)

  const answers: string[] = []
  for (const probe of task.probes) {
    const answer = await deps.model(context + '\n\nQuestion: ' + probe.q)
    answers.push(answer)
  }
  const probe = await scoreProbes(task.probes, answers, deps.judge)

  return { arm, objective, probe, combined: combine(objective, probe) }
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

export async function runBenchmark(
  tasks: BenchTask[],
  reps: number,
  deps: HarnessDeps
): Promise<BenchReport> {
  const taskReports: TaskReport[] = []

  for (const task of tasks) {
    const arms: ArmResult[] = []
    for (const arm of ARMS) {
      const repResults: ArmResult[] = []
      for (let r = 0; r < reps; r++) {
        repResults.push(await runArm(task, arm, deps))
      }
      arms.push({
        arm,
        objective: mean(repResults.map((x) => x.objective)),
        probe: mean(repResults.map((x) => x.probe)),
        combined: mean(repResults.map((x) => x.combined)),
      })
    }
    taskReports.push({ id: task.id, arms })
  }

  const armMean = (arm: Arm): number =>
    mean(
      taskReports.map(
        (t) => t.arms.find((a) => a.arm === arm)?.combined ?? 0
      )
    )

  const ceiling = armMean('ceiling')
  const compact = armMean('compact')
  const relay = armMean('relay')

  return {
    tasks: taskReports,
    summary: {
      ceiling,
      compact,
      relay,
      relayFidelity: fidelity(relay, ceiling),
      compactFidelity: fidelity(compact, ceiling),
    },
  }
}
