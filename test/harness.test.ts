import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { renderTranscript, buildArmContext } from '../bench/arms.js'
import { runArm, runBenchmark } from '../bench/harness.js'
import type { BenchTask, ModelFn, JudgeFn } from '../bench/types.js'

const here = dirname(fileURLToPath(import.meta.url))
const tasksDir = join(here, '..', 'bench', 'tasks')

async function loadTask(id: string): Promise<BenchTask> {
  const raw = await readFile(join(tasksDir, `${id}.json`), 'utf8')
  return JSON.parse(raw) as BenchTask
}

// A model stub that echoes back the part of its prompt after a marker so we can
// assert on what context it received, and that always mentions a fact.
function echoModel(fact: string): ModelFn {
  return async (prompt: string) => `${fact} :: ${prompt}`
}

const readTaskTranscript = async (p: string): Promise<string> =>
  readFile(join(tasksDir, p), 'utf8')

const ALL_TASK_IDS = [
  'retry-constant',
  'gateway-module',
  'ledger-function',
  'config-flag',
  'ingest-endpoint',
  'schema-field',
  'pulse-offset-bug',
  'chrono-warp-lib',
]

describe('renderTranscript', () => {
  it('renders role text and tool calls as readable plain text', async () => {
    const jsonl = await readTaskTranscript('retry-constant.jsonl')
    const text = renderTranscript(jsonl)
    expect(text.length).toBeGreaterThan(0)
    expect(text).toContain('KX9F_RETRY_MS')
  })
})

describe('buildArmContext', () => {
  it('ceiling arm contains transcript text', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    const model: ModelFn = async () => 'should not be called'
    const ctx = await buildArmContext('ceiling', jsonl, model)
    expect(ctx).toContain('zypher_gateway')
  })

  it('compact arm calls the model stub', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    let called = 0
    const model: ModelFn = async (p) => {
      called++
      return `SUMMARY of: ${p.slice(0, 10)}`
    }
    const ctx = await buildArmContext('compact', jsonl, model)
    expect(called).toBe(1)
    expect(ctx).toContain('SUMMARY of:')
  })

  it('relay arm returns a non-empty brief containing a file path from the jsonl', async () => {
    const jsonl = await readTaskTranscript('gateway-module.jsonl')
    const model: ModelFn = async () => 'should not be called'
    const ctx = await buildArmContext('relay', jsonl, model)
    expect(ctx.length).toBeGreaterThan(0)
    expect(ctx).toContain('## Goal')
    expect(ctx).toContain('zypher_gateway')
  })
})

describe('runArm', () => {
  it('scores objective 1 when the model echoes the discriminating fact', async () => {
    const task = await loadTask('retry-constant')
    const model = echoModel(task.successCheck.value)
    const judge: JudgeFn = async () => true
    const result = await runArm(task, 'relay', {
      model,
      judge,
      readTranscript: readTaskTranscript,
    })
    expect(result.arm).toBe('relay')
    expect(result.objective).toBe(1)
    expect(result.probe).toBe(1)
    expect(result.combined).toBeCloseTo(1)
  })

  it('scores objective 0 when the model never mentions the fact', async () => {
    const task = await loadTask('retry-constant')
    const model: ModelFn = async () => 'I have no idea what to do'
    const judge: JudgeFn = async () => false
    const result = await runArm(task, 'compact', {
      model,
      judge,
      readTranscript: readTaskTranscript,
    })
    expect(result.objective).toBe(0)
    expect(result.probe).toBe(0)
    expect(result.combined).toBe(0)
  })
})

describe('runBenchmark', () => {
  it('runs all 8 adversarial tasks across arms and returns fidelity numbers in [0,1]', async () => {
    const tasks = await Promise.all(ALL_TASK_IDS.map(loadTask))

    // The model echoes whatever context it is handed, EXCEPT when asked to
    // summarize (the compact arm): then it returns a lossy summary that drops
    // the discriminating fact. This makes compact strictly weaker than ceiling
    // and relay, which both carry the fact verbatim.
    const model: ModelFn = async (prompt) => {
      if (prompt.startsWith('Summarize this coding session')) {
        return 'A generic engineering session happened. Some code was edited.'
      }
      return prompt
    }
    // judge: correct iff the answer contains the expected snippet (case-insensitive)
    const judge: JudgeFn = async (_q, expected, answer) =>
      answer.toLowerCase().includes(expected.toLowerCase())

    const report = await runBenchmark(tasks, 1, {
      model,
      judge,
      readTranscript: readTaskTranscript,
    })

    expect(report.tasks.length).toBe(8)
    for (const t of report.tasks) {
      expect(t.arms.length).toBe(3)
    }
    const s = report.summary
    for (const v of [s.ceiling, s.compact, s.relay, s.relayFidelity, s.compactFidelity]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
      expect(Number.isFinite(v)).toBe(true)
    }
    // ceiling and relay carry the fact; compact (lossy) should be no stronger.
    expect(s.ceiling).toBeGreaterThan(0)
    expect(s.relay).toBeGreaterThan(0)
    expect(s.compact).toBeLessThanOrEqual(s.ceiling)
    expect(s.relayFidelity).toBeGreaterThan(s.compactFidelity)
  })

  it('issues model calls concurrently rather than strictly serially', async () => {
    const tasks = await Promise.all(ALL_TASK_IDS.map(loadTask))
    let active = 0
    let maxActive = 0
    const model: ModelFn = async (prompt) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 0)) // yield so overlapping calls can stack
      active--
      if (prompt.startsWith('Summarize this coding session')) {
        return 'A generic engineering session happened.'
      }
      return prompt
    }
    const judge: JudgeFn = async (_q, expected, answer) =>
      answer.toLowerCase().includes(expected.toLowerCase())

    const report = await runBenchmark(tasks, 1, {
      model,
      judge,
      readTranscript: readTaskTranscript,
    })

    // A strictly sequential harness never has more than one call in flight.
    expect(maxActive).toBeGreaterThan(1)
    expect(report.tasks.length).toBe(8)
  })

  it('averages over reps and tolerates ceiling=0', async () => {
    const tasks = await Promise.all(ALL_TASK_IDS.map(loadTask))
    const model: ModelFn = async () => 'nothing useful here'
    const judge: JudgeFn = async () => false
    const report = await runBenchmark(tasks, 2, {
      model,
      judge,
      readTranscript: readTaskTranscript,
    })
    expect(report.summary.ceiling).toBe(0)
    // fidelity must not be NaN/Infinity when ceiling is 0
    expect(report.summary.relayFidelity).toBe(0)
    expect(report.summary.compactFidelity).toBe(0)
  })
})
