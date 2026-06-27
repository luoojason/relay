import { spawn } from 'node:child_process'
import type { SpawnOptions } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { readFile, readdir, mkdtemp } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { runBenchmark } from './harness.js'
import type { HarnessDeps } from './harness.js'
import type { BenchReport, BenchTask, ModelFn, JudgeFn } from './types.js'

// SpawnFn mirrors the signature of node:child_process spawn so tests can
// inject a mock without importing the real spawn.
type SpawnFn = (
  command: string,
  args: string[],
  options: SpawnOptions
) => ChildProcess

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

const CLAUDE_TIMEOUT_MS = 60_000
const MAX_CONCURRENT = 4

// makeClaudeModel creates a ModelFn backed by the `claude` CLI (or an
// injected spawn replacement in tests). Each call produces an independent
// concurrency semaphore so that two concurrent runBench calls don't share
// state (Bug 4 / CORRECTNESS fix). The spawn function, cwd resolver, sleep
// function, and timeout are all injectable so tests can verify stdin-passing
// behaviour and retry logic without spawning the real CLI or waiting on real
// delays (Bug 2, Bug 3 fixes).
export function makeClaudeModel(
  spawnFn: SpawnFn = spawn as SpawnFn,
  getCwd: () => Promise<string> = getBenchCwd,
  maxConcurrent: number = MAX_CONCURRENT,
  sleepFn: (ms: number) => Promise<void> = sleep,
  timeoutMs: number = CLAUDE_TIMEOUT_MS
): ModelFn {
  // Per-instance semaphore — NOT module-level (Bug 4 fix).
  let active = 0
  const waiters: Array<() => void> = []

  async function acquire(): Promise<void> {
    if (active >= maxConcurrent) await new Promise<void>((r) => waiters.push(r))
    active++
  }

  function release(): void {
    active--
    const next = waiters.shift()
    if (next) next()
  }

  function claudeOnce(prompt: string, cwd: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Bug 3 fix: pass prompt via stdin instead of as a CLI argument. The
      // ceiling arm renders the full raw transcript into the prompt, which can
      // exceed macOS ARG_MAX (~1 MB) and make spawn fail silently (scored as a
      // miss). Writing to stdin has no size limit. The prompt is never in argv.
      const child = spawnFn('claude', ['-p', '-'], {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let out = ''
      let err = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('claude timed out after ' + timeoutMs + 'ms'))
      }, timeoutMs)
      child.stdout!.on('data', (d: Buffer) => {
        out += d
      })
      child.stderr!.on('data', (d: Buffer) => {
        err += d
      })
      child.on('error', (e: Error) => {
        clearTimeout(timer)
        reject(e)
      })
      child.on('close', (code: number | null) => {
        clearTimeout(timer)
        // Bug 2 fix: base success/failure on exit code, NOT stdout content.
        // A legitimate response that mentions "API Error" or "rate limit"
        // (e.g. a task about error-handling code) must not trigger retries.
        if (code === 0) {
          resolve(out.trim())
          return
        }
        reject(
          new Error(
            'claude exit ' + code + ': ' + (out + err).slice(0, 160)
          )
        )
      })
      // Write prompt to stdin and close so claude doesn't wait for more input.
      child.stdin!.write(prompt, 'utf8')
      child.stdin!.end()
    })
  }

  async function claudeWithRetry(
    prompt: string,
    cwd: string
  ): Promise<string> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await claudeOnce(prompt, cwd)
      } catch (e) {
        lastErr = e
        await sleepFn(1500 * Math.pow(2, attempt))
      }
    }
    console.error(
      'claude call failed after retries (scored as miss): ' +
        (lastErr as Error).message
    )
    return ''
  }

  return async (prompt: string): Promise<string> => {
    const cwd = await getCwd()
    await acquire()
    try {
      return await claudeWithRetry(prompt, cwd)
    } finally {
      release()
    }
  }
}

function makeDefaultJudge(model: ModelFn): JudgeFn {
  return async (
    question: string,
    expected: string,
    answer: string
  ): Promise<boolean> => {
    const prompt =
      'You are grading a short answer. Reply with exactly Y or N.\n' +
      'Question: ' +
      question +
      '\nExpected (the answer is correct if it conveys this): ' +
      expected +
      '\nCandidate answer: ' +
      answer +
      '\nReply Y if the candidate answer matches the expected meaning, otherwise N.'
    const out = (await model(prompt)).trim().toUpperCase()
    return out.startsWith('Y')
  }
}

// --- Offline dry-run: deterministic mock model + judge, zero API calls ---
//
// Mirrors the harness unit-test stub so the dry run exercises every code path
// (task loading, all three arms, scoring, fidelity math) without spawning
// `claude`. The model echoes its prompt back, so the ceiling and relay arms
// carry the planted fact verbatim and pass; for the compact arm's summarize
// prompt it returns a lossy summary that drops the fact, so compact fails.
// That yields sensible, deterministic fidelity numbers (relay > compact).
export const dryRunModel: ModelFn = async (prompt: string) => {
  if (prompt.startsWith('Summarize this coding session')) {
    return 'A generic engineering session happened. Some code was edited.'
  }
  return prompt
}

// Correct iff the answer contains the expected snippet (case-insensitive).
export const dryRunJudge: JudgeFn = async (_question, expected, answer) =>
  answer.toLowerCase().includes(expected.toLowerCase())

export function isDryRun(
  argv: readonly string[],
  env: Record<string, string | undefined>
): boolean {
  return argv.includes('--dry-run') || env['RELAY_BENCH_DRY_RUN'] === '1'
}

function isBenchTask(obj: unknown): obj is BenchTask {
  if (typeof obj !== 'object' || obj === null) return false
  const o = obj as Record<string, unknown>
  return (
    typeof o['id'] === 'string' &&
    typeof o['setupTranscript'] === 'string' &&
    typeof o['continuationPrompt'] === 'string' &&
    typeof o['successCheck'] === 'object' &&
    o['successCheck'] !== null &&
    Array.isArray(o['probes'])
  )
}

async function loadTasks(tasksDir: string): Promise<BenchTask[]> {
  const entries = await readdir(tasksDir)
  const jsonFiles = entries.filter((f) => f.endsWith('.json')).sort()
  const tasks: BenchTask[] = []
  for (const file of jsonFiles) {
    const raw = await readFile(join(tasksDir, file), 'utf8')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      console.warn('bench/run: skipping non-JSON file: ' + file)
      continue
    }
    if (!isBenchTask(parsed)) {
      console.warn('bench/run: skipping invalid task shape in: ' + file)
      continue
    }
    tasks.push(parsed)
  }
  return tasks
}

export interface RunBenchOptions {
  dryRun: boolean
  reps: number
}

// Loads the bundled tasks and runs the full benchmark. In dry-run mode the
// deterministic offline mocks are injected; otherwise the live `claude` CLI
// model and judge are used. Returns the structured report so callers (and
// tests) can inspect arms, scores, and fidelity without going through stdout.
//
// Bug 4 fix: each call creates a fresh makeClaudeModel() instance (with its
// own concurrency semaphore) so repeated programmatic runBench calls are
// fully independent and don't share leftover semaphore state.
export async function runBench(opts: RunBenchOptions): Promise<BenchReport> {
  const here = dirname(fileURLToPath(import.meta.url))
  const tasksDir = join(here, 'tasks')
  const tasks = await loadTasks(tasksDir)

  const readTranscript = (p: string): Promise<string> =>
    readFile(join(tasksDir, p), 'utf8')

  let deps: HarnessDeps
  if (opts.dryRun) {
    deps = { model: dryRunModel, judge: dryRunJudge, readTranscript }
  } else {
    // Fresh model + semaphore per runBench call — never shared across calls.
    const model = makeClaudeModel()
    const judge = makeDefaultJudge(model)
    deps = { model, judge, readTranscript }
  }

  return runBenchmark(tasks, opts.reps, deps)
}

async function main(): Promise<void> {
  const dryRun = isDryRun(process.argv, process.env)
  const reps = Number(process.env['RELAY_BENCH_REPS'] ?? (dryRun ? '1' : '3'))

  const report = await runBench({ dryRun, reps })

  const s = report.summary
  const pct = (n: number): string => (n * 100).toFixed(1) + '%'
  console.log(
    'relay continuation benchmark' +
      (dryRun ? ' (dry run: deterministic mock, no API calls)' : '')
  )
  console.log('tasks: ' + report.tasks.length + '  reps: ' + reps)
  console.log('ceiling (full context): ' + pct(s.ceiling))
  console.log('compact (lossy summary): ' + pct(s.compact))
  console.log('relay   (high-fidelity brief): ' + pct(s.relay))
  console.log('relay fidelity vs ceiling: ' + pct(s.relayFidelity))
  console.log('compact fidelity vs ceiling: ' + pct(s.compactFidelity))
}

// Only run when invoked directly (e.g. `tsx bench/run.ts`), not when imported
// by a test. realpath both sides so macOS /tmp -> /private/tmp and other
// symlinks do not defeat the comparison.
function isEntrypoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntrypoint()) {
  main().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}
