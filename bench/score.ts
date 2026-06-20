import type { Probe, SuccessCheck, JudgeFn } from './types.js'

export function scoreObjective(output: string, check: SuccessCheck): number {
  const haystack = output.toLowerCase()
  const needle = check.value.toLowerCase()
  return haystack.includes(needle) ? 1 : 0
}

export async function scoreProbes(
  probes: Probe[],
  answers: string[],
  judge: JudgeFn
): Promise<number> {
  if (probes.length === 0) return 0
  let correct = 0
  for (let i = 0; i < probes.length; i++) {
    const probe = probes[i]!
    const answer = answers[i] ?? ''
    const ok = await judge(probe.q, probe.expect, answer)
    if (ok) correct++
  }
  return correct / probes.length
}

export function combine(objective: number, probe: number): number {
  return 0.5 * objective + 0.5 * probe
}

export function fidelity(armScore: number, ceilingScore: number): number {
  return ceilingScore === 0 ? 0 : armScore / ceilingScore
}
