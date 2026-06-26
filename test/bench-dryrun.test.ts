import { describe, it, expect, vi } from 'vitest'
import { runBench, dryRunModel, dryRunJudge, isDryRun } from '../bench/run.js'
import type { Arm } from '../bench/types.js'

// Fail loudly if the dry run ever reaches the live `claude` CLI. run.ts imports
// spawn from node:child_process; replacing it with a throwing spy proves the
// whole pipeline runs with zero process spawns (and there is no other network).
const { spawnSpy } = vi.hoisted(() => ({
  spawnSpy: vi.fn(() => {
    throw new Error('spawn must not be called in dry-run mode')
  }),
}))
vi.mock('node:child_process', () => ({ spawn: spawnSpy }))

const ARMS: Arm[] = ['ceiling', 'compact', 'relay']

describe('isDryRun', () => {
  it('detects the --dry-run flag', () => {
    expect(isDryRun(['node', 'run.ts', '--dry-run'], {})).toBe(true)
  })

  it('detects the RELAY_BENCH_DRY_RUN env var', () => {
    expect(isDryRun(['node', 'run.ts'], { RELAY_BENCH_DRY_RUN: '1' })).toBe(true)
  })

  it('is false with no flag and no env var', () => {
    expect(isDryRun(['node', 'run.ts'], {})).toBe(false)
    expect(isDryRun(['node', 'run.ts'], { RELAY_BENCH_DRY_RUN: '0' })).toBe(false)
  })
})

describe('dry-run mock model and judge', () => {
  it('model drops the fact for the compact summarize prompt', async () => {
    const out = await dryRunModel(
      'Summarize this coding session so another engineer can continue:\nKX9F_RETRY_MS'
    )
    expect(out).not.toContain('KX9F_RETRY_MS')
  })

  it('model echoes other prompts verbatim so facts survive', async () => {
    expect(await dryRunModel('context KX9F_RETRY_MS')).toContain('KX9F_RETRY_MS')
  })

  it('judge matches case-insensitively on containment', async () => {
    expect(await dryRunJudge('q', 'KX9F_RETRY_MS', 'value is kx9f_retry_ms')).toBe(true)
    expect(await dryRunJudge('q', 'KX9F_RETRY_MS', 'no idea')).toBe(false)
  })
})

describe('runBench dry-run end-to-end', () => {
  it('runs the whole pipeline offline and returns a complete report', async () => {
    const report = await runBench({ dryRun: true, reps: 1 })

    // Complete structure: every task carries all three arms with finite,
    // in-range objective/probe/combined scores.
    expect(report.tasks.length).toBeGreaterThanOrEqual(1)
    for (const t of report.tasks) {
      expect([...t.arms.map((a) => a.arm)].sort()).toEqual([...ARMS].sort())
      for (const a of t.arms) {
        for (const v of [a.objective, a.probe, a.combined]) {
          expect(Number.isFinite(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
          expect(v).toBeLessThanOrEqual(1)
        }
      }
    }

    // Summary: all five fields present, in range, and deterministic.
    const s = report.summary
    for (const v of [s.ceiling, s.compact, s.relay, s.relayFidelity, s.compactFidelity]) {
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }

    // The summarize mock strips every fact, so the compact arm and its fidelity
    // are deterministically zero regardless of task content.
    expect(s.compact).toBe(0)
    expect(s.compactFidelity).toBe(0)

    // Ceiling and relay carry the planted facts; relay must beat compact.
    expect(s.ceiling).toBeGreaterThan(0)
    expect(s.relay).toBeGreaterThan(0)
    expect(s.relay).toBeLessThanOrEqual(s.ceiling)
    expect(s.relayFidelity).toBeGreaterThan(s.compactFidelity)

    // Proof of offline operation: the live CLI was never spawned.
    expect(spawnSpy).not.toHaveBeenCalled()
  })
})
