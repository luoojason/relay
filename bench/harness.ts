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

  // The continuation and the probe answers all depend only on `context`, so
  // they are independent and can run concurrently. Promise.all preserves order,
  // so answers[i] still lines up with probes[i] in scoreProbes. The model's own
  // concurrency cap bounds how many of these actually run at once.
  const [continuation, answers] = await Promise.all([
    deps.model(context + '\n\n' + task.continuationPrompt),
    Promise.all(
      task.probes.map((probe) => deps.model(context + '\n\nQuestion: ' + probe.q))
    ),
  ])
  const objective = scoreObjective(continuation, task.successCheck)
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
  // Every (task, arm, rep) run is independent, so fan them all out and let the
  // model's concurrency cap throttle the actual parallelism. Aggregation is
  // order-independent (means), so results match the sequential version exactly.
  const taskReports: TaskReport[] = await Promise.all(
    tasks.map(async (task): Promise<TaskReport> => {
      const arms = await Promise.all(
        ARMS.map(async (arm): Promise<ArmResult> => {
          const repResults = await Promise.all(
            Array.from({ length: reps }, () => runArm(task, arm, deps))
          )
          return {
            arm,
            objective: mean(repResults.map((x) => x.objective)),
            probe: mean(repResults.map((x) => x.probe)),
            combined: mean(repResults.map((x) => x.combined)),
          }
        })
      )
      return { id: task.id, arms }
    })
  )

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
