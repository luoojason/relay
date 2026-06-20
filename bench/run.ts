import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { runBenchmark } from './harness.js'
import type { BenchTask, ModelFn, JudgeFn } from './types.js'

const execFileAsync = promisify(execFile)

// defaultModel runs whatever the user's `claude` CLI is configured to run.
// It is intentionally NOT imported by any test so the suite never spawns a
// real model. This entry point is for the gated, money-spending benchmark the
// user runs by hand.
const defaultModel: ModelFn = async (prompt: string) => {
  const { stdout } = await execFileAsync('claude', ['-p', prompt], {
    maxBuffer: 64 * 1024 * 1024,
  })
  return stdout.trim()
}

const defaultJudge: JudgeFn = async (question, expected, answer) => {
  const prompt =
    'You are grading a short answer. Reply with exactly Y or N.\n' +
    'Question: ' +
    question +
    '\nExpected (the answer is correct if it conveys this): ' +
    expected +
    '\nCandidate answer: ' +
    answer +
    '\nReply Y if the candidate answer matches the expected meaning, otherwise N.'
  const out = (await defaultModel(prompt)).trim().toUpperCase()
  return out.startsWith('Y')
}

async function loadTasks(tasksDir: string): Promise<BenchTask[]> {
  const entries = await readdir(tasksDir)
  const jsonFiles = entries.filter((f) => f.endsWith('.json')).sort()
  const tasks: BenchTask[] = []
  for (const file of jsonFiles) {
    const raw = await readFile(join(tasksDir, file), 'utf8')
    tasks.push(JSON.parse(raw) as BenchTask)
  }
  return tasks
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url))
  const tasksDir = join(here, 'tasks')
  const tasks = await loadTasks(tasksDir)

  const reps = Number(process.env['RELAY_BENCH_REPS'] ?? '3')

  const readTranscript = (p: string): Promise<string> =>
    readFile(join(tasksDir, p), 'utf8')

  const report = await runBenchmark(tasks, reps, {
    model: defaultModel,
    judge: defaultJudge,
    readTranscript,
  })

  const s = report.summary
  const pct = (n: number): string => (n * 100).toFixed(1) + '%'
  console.log('relay continuation benchmark')
  console.log('tasks: ' + report.tasks.length + '  reps: ' + reps)
  console.log('ceiling (full context): ' + pct(s.ceiling))
  console.log('compact (lossy summary): ' + pct(s.compact))
  console.log('relay   (high-fidelity brief): ' + pct(s.relay))
  console.log('relay fidelity vs ceiling: ' + pct(s.relayFidelity))
  console.log('compact fidelity vs ceiling: ' + pct(s.compactFidelity))
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
