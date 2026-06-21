import { spawn } from 'node:child_process'
import { readFile, readdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { runBenchmark } from './harness.js'
import type { BenchTask, ModelFn, JudgeFn } from './types.js'

// defaultModel runs the user's `claude` CLI. NOT imported by any test (the
// suite is model-free). This is the gated, money-spending run.
//
// Robustness for hundreds of nested calls: a fresh mkdtemp cwd (so nested
// claude does not load this project's CLAUDE.md), stdin closed (claude
// otherwise waits 3s for stdin it never gets), a concurrency cap (too many
// parallel CLIs cause FailedToOpenSocket), and retry-with-backoff so one
// transient blip never crashes the whole benchmark.
let _benchCwd: string | undefined
async function getBenchCwd(): Promise<string> {
  if (!_benchCwd) _benchCwd = await mkdtemp(join(tmpdir(), 'relay-bench-'))
  return _benchCwd
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function claudeOnce(prompt: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p', prompt], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => {
      out += d
    })
    child.stderr.on('data', (d) => {
      err += d
    })
    child.on('error', reject)
    child.on('close', (code) => {
      const transient = /API Error|FailedToOpenSocket|Unable to connect|rate.?limit|overloaded/i
      if (code === 0 && !transient.test(out)) resolve(out.trim())
      else reject(new Error('claude exit ' + code + ': ' + (out + err).slice(0, 160)))
    })
  })
}

async function claudeWithRetry(prompt: string, cwd: string): Promise<string> {
  let lastErr: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await claudeOnce(prompt, cwd)
    } catch (e) {
      lastErr = e
      await sleep(1500 * Math.pow(2, attempt))
    }
  }
  console.error('claude call failed after retries (scored as miss): ' + (lastErr as Error).message)
  return ''
}

// Concurrency cap: too many parallel claude CLIs exhaust sockets.
const MAX_CONCURRENT = 4
let active = 0
const waiters: Array<() => void> = []
async function acquire(): Promise<void> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((r) => waiters.push(r))
  active++
}
function release(): void {
  active--
  const next = waiters.shift()
  if (next) next()
}

const defaultModel: ModelFn = async (prompt: string) => {
  await acquire()
  try {
    return await claudeWithRetry(prompt, await getBenchCwd())
  } finally {
    release()
  }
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
