import { describe, it, expect } from 'vitest'
import { scoreObjective, scoreProbes, combine, fidelity } from '../bench/score.js'
import type { Probe, SuccessCheck, JudgeFn } from '../bench/types.js'

describe('scoreObjective', () => {
  it('returns 1 when output contains the exact check value', () => {
    const check: SuccessCheck = { type: 'contains', value: 'KX9F_RETRY_MS' }
    expect(scoreObjective('use KX9F_RETRY_MS here', check)).toBe(1)
  })

  it('is case-sensitive: wrong case returns 0', () => {
    const check: SuccessCheck = { type: 'contains', value: 'KX9F_RETRY_MS' }
    expect(scoreObjective('use kx9f_retry_ms here', check)).toBe(0)
  })

  it('returns 0 when the token is absent', () => {
    const check: SuccessCheck = { type: 'contains', value: 'KX9F_RETRY_MS' }
    expect(scoreObjective('I have no idea what constant to use', check)).toBe(0)
  })

  it('returns 1 for invented path token present in output', () => {
    const check: SuccessCheck = { type: 'contains', value: 'zypher_gateway' }
    expect(scoreObjective('import from ./internal/zypher_gateway.js', check)).toBe(1)
  })

  it('returns 0 for near-miss with different case', () => {
    const check: SuccessCheck = { type: 'contains', value: 'reconcileMutationLedger' }
    expect(scoreObjective('reconcileMutationledger(batch)', check)).toBe(0)
  })
})

describe('scoreProbes', () => {
  it('returns the fraction the judge marks correct', async () => {
    const probes: Probe[] = [
      { q: 'which constant', expect: 'KX9F_RETRY_MS' },
      { q: 'what value', expect: '4200' },
      { q: 'which file', expect: 'src/config/retry.ts' },
      { q: 'when', expect: 'always' },
    ]
    const answers = ['a', 'b', 'c', 'd']
    let i = 0
    // alternating true/false -> 2 of 4 correct
    const judge: JudgeFn = async () => {
      const v = i % 2 === 0
      i++
      return v
    }
    const frac = await scoreProbes(probes, answers, judge)
    expect(frac).toBeCloseTo(0.5)
  })

  it('returns 0 for an empty probe set', async () => {
    const judge: JudgeFn = async () => true
    expect(await scoreProbes([], [], judge)).toBe(0)
  })

  it('passes each probe question, expected, and aligned answer to the judge', async () => {
    const probes: Probe[] = [{ q: 'which constant', expect: 'KX9F_RETRY_MS' }]
    const seen: Array<[string, string, string]> = []
    const judge: JudgeFn = async (q, e, a) => {
      seen.push([q, e, a])
      return true
    }
    await scoreProbes(probes, ['KX9F_RETRY_MS is the one'], judge)
    expect(seen).toEqual([['which constant', 'KX9F_RETRY_MS', 'KX9F_RETRY_MS is the one']])
  })
})

describe('combine', () => {
  it('is the equal-weight average of objective and probe', () => {
    expect(combine(1, 0)).toBeCloseTo(0.5)
    expect(combine(1, 1)).toBeCloseTo(1)
    expect(combine(0, 0)).toBeCloseTo(0)
    expect(combine(1, 0.5)).toBeCloseTo(0.75)
  })
})

describe('fidelity', () => {
  it('divides arm score by ceiling score', () => {
    expect(fidelity(0.9, 1.0)).toBeCloseTo(0.9)
  })

  it('returns 0 when ceiling is 0', () => {
    expect(fidelity(0.5, 0)).toBe(0)
  })
})
