/**
 * Tests for four harness validity + robustness bugs found in the audit.
 * ALL TESTS ARE OFFLINE — no real `claude` CLI is ever spawned.
 *
 * Bug 1 — FAIRNESS  (bench/arms.ts): relay arm was built with empty journal
 *   so Decisions section was always blank, underestimating relay fidelity.
 * Bug 2 — ROBUSTNESS (bench/run.ts): transient-error detection matched stdout
 *   text, causing legitimate responses containing "rate limit" etc. to retry.
 * Bug 3 — ROBUSTNESS (bench/run.ts): large prompts were passed as CLI args,
 *   risking ARG_MAX overflow on macOS (~1 MB); now written to stdin.
 * Bug 4 — CORRECTNESS (bench/run.ts): active + waiters were module-level,
 *   shared across all runBench calls in a process; now per-instance.
 */
import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { buildArmContext, JOURNAL_PROMPT } from '../bench/arms.js'
import { makeClaudeModel, runBench } from '../bench/run.js'
import type { ModelFn } from '../bench/types.js'

const here = dirname(fileURLToPath(import.meta.url))
const tasksDir = join(here, '..', 'bench', 'tasks')
const readTaskTranscript = (p: string): Promise<string> =>
  readFile(join(tasksDir, p), 'utf8')

// ---------------------------------------------------------------------------
// Helpers: spawn functions that create fresh fake processes on each call.
//
// CRITICAL: the setImmediate that emits 'close' is scheduled INSIDE the
// spawn function body (not in the test body), so it fires after claudeOnce
// has attached its listeners to the child process.
// ---------------------------------------------------------------------------

interface FakeProcess extends EventEmitter {
  stdout: PassThrough
  stderr: PassThrough
  stdin: PassThrough
  kill: ReturnType<typeof vi.fn>
}

const NOOP_SLEEP = async (_ms: number): Promise<void> => {}

/**
 * Returns a vi.fn() that acts as `spawn`: each call creates a fresh fake
 * process that resolves with the given exit code + stdout text.
 * Data written to proc.stdin is accumulated in `stdinWrites` (if provided).
 */
function makeResolvingSpawnFn(opts: {
  exitCode?: number
  stdoutText?: string
  stderrText?: string
  stdinWrites?: string[]
}) {
  return vi.fn(() => {
    const proc = new EventEmitter() as FakeProcess
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = new PassThrough()
    proc.kill = vi.fn()

    if (opts.stdinWrites) {
      proc.stdin.on('data', (chunk: Buffer) =>
        opts.stdinWrites!.push(chunk.toString('utf8'))
      )
    }

    // Schedule close INSIDE the spawn fn so it fires AFTER claudeOnce
    // attaches its 'data' and 'close' listeners (all synchronous in the
    // Promise constructor that follows the spawn call).
    setImmediate(() => {
      proc.stdout.push(opts.stdoutText ?? '')
      proc.stdout.push(null) // EOF
      proc.stderr.push(opts.stderrText ?? '')
      proc.stderr.push(null)
      proc.emit('close', opts.exitCode ?? 0)
    })

    return proc
  })
}

/**
 * Returns a vi.fn() spawn that always creates a process exiting with code 1.
 * Used to test retry behaviour.
 */
function makeFailingSpawnFn(exitCode = 1) {
  return vi.fn(() => {
    const proc = new EventEmitter() as FakeProcess
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = new PassThrough()
    proc.kill = vi.fn()
    setImmediate(() => {
      proc.stdout.push('error output')
      proc.stdout.push(null)
      proc.stderr.push(null)
      proc.emit('close', exitCode)
    })
    return proc
  })
}

// ---------------------------------------------------------------------------
// Bug 1 — FAIRNESS: relay arm journal generation
// ---------------------------------------------------------------------------

describe('Bug 1 — relay arm uses model for journal and reflects production fidelity', () => {
  it('relay arm calls model with JOURNAL_PROMPT prefix to derive journal content', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    let journalCallPrompt = ''
    const model: ModelFn = async (p) => {
      if (p.startsWith('List the key technical decisions')) {
        journalCallPrompt = p
        return '- created zypher_gateway module: avoids naming collision'
      }
      return p
    }
    await buildArmContext('relay', jsonl, model)
    expect(journalCallPrompt).toMatch(/^List the key technical decisions/)
    // Verify the exported constant is the actual prefix used
    expect(journalCallPrompt).toContain(JOURNAL_PROMPT.slice(0, 40))
  })

  it('relay arm includes journal/decisions content in the rendered brief', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    const DECISION =
      '- zypher_gateway naming chosen: avoids collision with existing routing layer'
    const model: ModelFn = async (p) => {
      if (p.startsWith('List the key technical decisions')) return DECISION
      return p
    }
    const ctx = await buildArmContext('relay', jsonl, model)
    // Journal content must appear in the Decisions section
    expect(ctx).toContain('## Decisions')
    expect(ctx).toContain(DECISION)
  })

  it('relay arm still produces a valid brief when journal is empty string', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    const model: ModelFn = async (p) => {
      if (p.startsWith('List the key technical decisions')) return ''
      return p
    }
    const ctx = await buildArmContext('relay', jsonl, model)
    expect(ctx).toContain('## Goal')
    expect(ctx).toContain('## Decisions')
    expect(ctx.length).toBeGreaterThan(0)
  })

  it('relay arm carries discriminating transcript fact via facts extraction', async () => {
    // Core fidelity guarantee: the fact (file name used as success check) must
    // survive into the relay brief so the model can answer continuation probes.
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    const model: ModelFn = async (p) => p // echo — journal echoes transcript
    const ctx = await buildArmContext('relay', jsonl, model)
    expect(ctx).toContain('zypher_gateway')
  })
})

// ---------------------------------------------------------------------------
// Bug 2 — ROBUSTNESS: transient detection must not inspect stdout text
// ---------------------------------------------------------------------------

describe('Bug 2 — stdout "rate limit" text does not trigger retry', () => {
  it('resolves successfully when exit code is 0 even if stdout contains "rate limit"', async () => {
    const BODY =
      'Here is error handling: rate limit exceeded, retry with API Error backoff'
    const spawnFn = makeResolvingSpawnFn({ exitCode: 0, stdoutText: BODY })
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    const result = await model('prompt about rate-limit handling')

    expect(result).toBe(BODY)
    // No retry: spawn called exactly once
    expect(spawnFn).toHaveBeenCalledTimes(1)
  })

  it('resolves when stdout contains "API Error" and "FailedToOpenSocket" with exit code 0', async () => {
    const BODY = 'Handle API Error codes and FailedToOpenSocket gracefully'
    const spawnFn = makeResolvingSpawnFn({ exitCode: 0, stdoutText: BODY })
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    const result = await model('any prompt')

    expect(result).toBe(BODY)
    expect(spawnFn).toHaveBeenCalledTimes(1)
  })

  it('retries exactly 5 times on non-zero exit code and returns empty string', async () => {
    // Uses no-op sleep so retries are instant; each call gets a fresh process
    // that exits with code 1. After 5 failed attempts the model returns ''.
    const spawnFn = makeFailingSpawnFn(1)
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    const result = await model('any prompt')

    expect(result).toBe('')
    expect(spawnFn).toHaveBeenCalledTimes(5)
  })
})

// ---------------------------------------------------------------------------
// Bug 3 — ROBUSTNESS: prompt delivered via stdin, never as a CLI arg
// ---------------------------------------------------------------------------

describe('Bug 3 — large prompt is passed via stdin, not as a CLI argument', () => {
  it('spawn args never contain the prompt text', async () => {
    const PROMPT = 'This is the model prompt that must not appear in argv'
    const spawnFn = makeResolvingSpawnFn({ exitCode: 0, stdoutText: 'ok' })
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    await model(PROMPT)

    expect(spawnFn).toHaveBeenCalledTimes(1)
    const [_cmd, args] = spawnFn.mock.calls[0]! as unknown as [string, string[]]
    // The prompt must not appear anywhere in the argv
    expect(args.join('\x00')).not.toContain(PROMPT)
  })

  it('a 1 MB prompt is written to stdin, not placed in argv', async () => {
    const LARGE_PROMPT = 'x'.repeat(1_000_000)
    const stdinWrites: string[] = []
    const spawnFn = makeResolvingSpawnFn({
      exitCode: 0,
      stdoutText: 'response',
      stdinWrites,
    })
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    await model(LARGE_PROMPT)

    // Prompt must NOT be in argv (even a small slice of it)
    const [_cmd, args] = spawnFn.mock.calls[0]! as unknown as [string, string[]]
    expect(args.join('\x00')).not.toContain('x'.repeat(100))

    // Prompt MUST have been written to stdin
    expect(stdinWrites.join('')).toBe(LARGE_PROMPT)
  })

  it('stdin.write receives the exact prompt string', async () => {
    const PROMPT = 'exact prompt value for stdin capture test'
    const stdinWrites: string[] = []
    const spawnFn = makeResolvingSpawnFn({
      exitCode: 0,
      stdoutText: 'done',
      stdinWrites,
    })
    const model = makeClaudeModel(
      spawnFn as never,
      async () => '/tmp',
      4,
      NOOP_SLEEP
    )

    await model(PROMPT)

    expect(stdinWrites.join('')).toBe(PROMPT)
  })
})

// ---------------------------------------------------------------------------
// Bug 4 — CORRECTNESS: semaphore state is per-makeClaudeModel instance
// ---------------------------------------------------------------------------

describe('Bug 4 — runBench calls are independent (no shared semaphore state)', () => {
  it('two sequential runBench dry-run calls both produce valid, identical reports', async () => {
    const report1 = await runBench({ dryRun: true, reps: 1 })
    const report2 = await runBench({ dryRun: true, reps: 1 })

    for (const report of [report1, report2]) {
      expect(report.tasks.length).toBeGreaterThanOrEqual(1)
      expect(report.summary.relay).toBeGreaterThan(0)
      expect(report.summary.ceiling).toBeGreaterThan(0)
      expect(Number.isFinite(report.summary.relayFidelity)).toBe(true)
      expect(report.summary.relayFidelity).toBeGreaterThan(0)
    }
    // Deterministic mocks: both runs must produce identical numbers
    expect(report1.summary.relay).toBe(report2.summary.relay)
    expect(report1.summary.ceiling).toBe(report2.summary.ceiling)
    expect(report1.tasks.length).toBe(report2.tasks.length)
  })

  it('makeClaudeModel instances have independent semaphore: model A saturated does not block model B', async () => {
    // model A occupies its only slot (maxConcurrent=1) with a hanging process.
    // model B (independent instance, also maxConcurrent=1) must resolve
    // immediately without waiting on model A's semaphore slot.
    // With the OLD code (shared module-level active), model B would see
    // active=1 from model A and block. With the FIX (per-instance), it doesn't.

    let procA: FakeProcess | undefined
    const spawnA = vi.fn(() => {
      const proc = new EventEmitter() as FakeProcess
      proc.stdout = new PassThrough()
      proc.stderr = new PassThrough()
      proc.stdin = new PassThrough()
      proc.kill = vi.fn()
      procA = proc
      // No setImmediate close — process hangs until test manually closes it
      return proc
    })
    const modelA = makeClaudeModel(
      spawnA as never,
      async () => '/tmp',
      1,
      NOOP_SLEEP,
      60_000
    )

    const spawnB = makeResolvingSpawnFn({ exitCode: 0, stdoutText: 'model-B-ok' })
    const modelB = makeClaudeModel(
      spawnB as never,
      async () => '/tmp',
      1,
      NOOP_SLEEP,
      60_000
    )

    // Start model A: getCwd() is async so the actual spawn is deferred one
    // microtask. After that, model A's slot is occupied (active=1 of max 1).
    const aPromise = modelA('prompt-a')

    // One setImmediate tick is enough to let modelA complete getCwd,
    // acquire its slot, and call spawnA.
    await new Promise<void>((r) => setImmediate(r))

    // Verify model A actually called spawnA (its slot is now taken)
    expect(spawnA).toHaveBeenCalledTimes(1)
    expect(procA).toBeDefined()

    // model B has its OWN semaphore starting at active=0. It must not block.
    const bResult = await modelB('prompt-b')
    expect(bResult).toBe('model-B-ok')

    // Clean up: emit close on procA so aPromise resolves and the timer clears.
    procA!.emit('close', 0)
    const aResult = await aPromise
    // procA had no stdout data, so result is ''
    expect(aResult).toBe('')
  })

  it('two concurrent runBench dry-run calls both complete without deadlock', async () => {
    const [r1, r2] = await Promise.all([
      runBench({ dryRun: true, reps: 1 }),
      runBench({ dryRun: true, reps: 1 }),
    ])
    expect(r1.tasks.length).toBeGreaterThanOrEqual(1)
    expect(r2.tasks.length).toBe(r1.tasks.length)
    expect(r1.summary.relay).toBeGreaterThan(0)
    expect(r2.summary.relay).toBeGreaterThan(0)
  })
})
