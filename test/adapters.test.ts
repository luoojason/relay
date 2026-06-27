import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { runStop, runSessionStart, runPreCompact, STANDING_INSTRUCTION } from '../src/hooks.js'
import { dispatch } from '../src/cli.js'
import { readJson, readText } from '../src/state.js'
import type { Facts } from '../src/types.js'

const fixtureAbs = fileURLToPath(new URL('./fixtures/session.jsonl', import.meta.url))

let tmp: string
let tmp2: string

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'relay-test-'))
  tmp2 = await mkdtemp(join(tmpdir(), 'relay-test-empty-'))
})

// No afterEach cleanup so we can inspect on failure; tests are isolated per beforeEach.

describe('runStop', () => {
  it('writes .relay/facts.json and .relay/brief.md', async () => {
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
    const factsPath = join(tmp, '.relay', 'facts.json')
    const briefPath = join(tmp, '.relay', 'brief.md')
    expect(existsSync(factsPath)).toBe(true)
    expect(existsSync(briefPath)).toBe(true)
  })

  it('brief.md is non-empty after processing the fixture', async () => {
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
    const briefPath = join(tmp, '.relay', 'brief.md')
    const { readText } = await import('../src/state.js')
    const brief = await readText(briefPath)
    expect(brief.trim().length).toBeGreaterThan(0)
  })

  it('facts.json contains expected structure', async () => {
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
    const factsPath = join(tmp, '.relay', 'facts.json')
    const facts = await readJson<Facts>(factsPath)
    expect(facts).not.toBeNull()
    expect(Array.isArray(facts!.files)).toBe(true)
    expect(Array.isArray(facts!.commands)).toBe(true)
  })

  it('resets the offset when the transcript path changes (offset is keyed per transcript)', async () => {
    // Refresh against fixture A advances the offset to the end of A.
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
    const stateA = await readJson<{ lastOffset: number; transcriptPath: string }>(
      join(tmp, '.relay', 'state.json')
    )
    expect(stateA!.lastOffset).toBeGreaterThan(0)
    expect(stateA!.transcriptPath).toBe(fixtureAbs)

    // Build a DIFFERENT, smaller transcript B with a marker unique to B.
    const transcriptB = join(tmp2, 'sessionB.jsonl')
    const uniquePath = 'src/UNIQUE_B_MARKER.ts'
    const lineB = JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: uniquePath, old_string: 'x', new_string: 'y' } }] },
    })
    await writeFile(transcriptB, lineB + '\n', 'utf8')

    // Refresh against B. The stale (larger) offset from A must not skip B;
    // B must be read from 0 so its content shows up in facts.
    await runStop({ cwd: tmp, transcript_path: transcriptB })
    const facts = await readJson<Facts>(join(tmp, '.relay', 'facts.json'))
    expect(facts!.files.some(f => f.path === uniquePath)).toBe(true)

    const stateB = await readJson<{ lastOffset: number; transcriptPath: string }>(
      join(tmp, '.relay', 'state.json')
    )
    expect(stateB!.transcriptPath).toBe(transcriptB)
  })
})

describe('runSessionStart - clear/compact/resume', () => {
  beforeEach(async () => {
    // Populate state by running stop first
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
  })

  it('source:clear returns JSON with hookSpecificOutput containing brief content', async () => {
    const out = await runSessionStart({ cwd: tmp, source: 'clear' })
    expect(out).not.toBe('')
    const parsed = JSON.parse(out)
    const ctx: string = parsed.hookSpecificOutput.additionalContext
    expect(ctx.trim().length).toBeGreaterThan(0)
  })

  it('source:clear additionalContext contains STANDING_INSTRUCTION', async () => {
    const out = await runSessionStart({ cwd: tmp, source: 'clear' })
    const parsed = JSON.parse(out)
    const ctx: string = parsed.hookSpecificOutput.additionalContext
    expect(ctx).toContain(STANDING_INSTRUCTION)
  })

  it('source:clear hookEventName is SessionStart', async () => {
    const out = await runSessionStart({ cwd: tmp, source: 'clear' })
    const parsed = JSON.parse(out)
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SessionStart')
  })

  it('source:compact also returns non-empty brief', async () => {
    const out = await runSessionStart({ cwd: tmp, source: 'compact' })
    expect(out).not.toBe('')
    const parsed = JSON.parse(out)
    const ctx: string = parsed.hookSpecificOutput.additionalContext
    expect(ctx.trim().length).toBeGreaterThan(0)
  })

  it('source:resume also returns non-empty brief', async () => {
    const out = await runSessionStart({ cwd: tmp, source: 'resume' })
    expect(out).not.toBe('')
    const parsed = JSON.parse(out)
    const ctx: string = parsed.hookSpecificOutput.additionalContext
    expect(ctx.trim().length).toBeGreaterThan(0)
  })
})

describe('runSessionStart - startup (no injection)', () => {
  it('source:startup returns empty string even with brief present', async () => {
    // First populate the brief
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
    const out = await runSessionStart({ cwd: tmp, source: 'startup' })
    expect(out).toBe('')
  })

  it('source:startup with empty cwd also returns empty string', async () => {
    const out = await runSessionStart({ cwd: tmp2, source: 'startup' })
    expect(out).toBe('')
  })

  it('no brief at all (empty cwd) with source:clear returns empty string', async () => {
    const out = await runSessionStart({ cwd: tmp2, source: 'clear' })
    expect(out).toBe('')
  })
})

describe('runPreCompact', () => {
  it('returns empty string', async () => {
    const out = await runPreCompact({ cwd: tmp, transcript_path: fixtureAbs })
    expect(out).toBe('')
  })

  it('facts.json exists after precompact', async () => {
    await runPreCompact({ cwd: tmp, transcript_path: fixtureAbs })
    const factsPath = join(tmp, '.relay', 'facts.json')
    expect(existsSync(factsPath)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Redaction side-effect tests — secrets must not reach disk artifacts
// ---------------------------------------------------------------------------

describe('redaction — secrets never reach facts.json or brief.md', () => {
  it('a secret in a transcript Edit event is redacted before facts.json is written', async () => {
    // Build a minimal transcript with an Edit whose new_string contains a secret.
    const secretKey = 'sk-ant-api03-TestKeyThatShouldNeverHitDisk0000'
    const transcriptLine = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'tool_use',
          name: 'Edit',
          input: {
            file_path: 'src/config.ts',
            old_string: 'const KEY = ""',
            new_string: `const KEY = "${secretKey}"`,
          },
        }],
      },
    })
    const transcriptPath = join(tmp, 'secret.jsonl')
    await writeFile(transcriptPath, transcriptLine + '\n', 'utf8')

    await runStop({ cwd: tmp, transcript_path: transcriptPath })

    const factsRaw = await readText(join(tmp, '.relay', 'facts.json'))
    const briefRaw = await readText(join(tmp, '.relay', 'brief.md'))

    expect(factsRaw).not.toContain(secretKey)
    expect(briefRaw).not.toContain(secretKey)
  })

  it('a secret written to the journal is redacted before brief.md is written', async () => {
    // Pre-create a .relay dir with a journal that contains a leaked secret.
    const relayDir = join(tmp2, '.relay')
    await mkdir(relayDir, { recursive: true })
    const leakedToken = 'ghp_' + 'L'.repeat(36)
    await writeFile(join(relayDir, 'journal.md'), `- decided to use token ${leakedToken}\n`, 'utf8')

    await runStop({ cwd: tmp2, transcript_path: fixtureAbs })

    const briefRaw = await readText(join(tmp2, '.relay', 'brief.md'))
    expect(briefRaw).not.toContain(leakedToken)
    expect(briefRaw).toContain('[REDACTED]')
  })

  it('dispatch handoff side-effects: facts.json and brief.md are written and clean', async () => {
    const transcriptLine = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'tool_use',
          name: 'Bash',
          input: { command: 'export STRIPE_SECRET=sk_live_TestShouldBeRedacted12345678' },
        }],
      },
    })
    const transcriptPath = join(tmp, 'handoff.jsonl')
    await writeFile(transcriptPath, transcriptLine + '\n', 'utf8')

    const result = await dispatch('handoff', { cwd: tmp, transcript_path: transcriptPath })
    expect(result).toBe('')  // dispatch handoff returns empty string

    const factsPath = join(tmp, '.relay', 'facts.json')
    const briefPath = join(tmp, '.relay', 'brief.md')
    expect(existsSync(factsPath)).toBe(true)
    expect(existsSync(briefPath)).toBe(true)

    const factsRaw = await readText(factsPath)
    const briefRaw = await readText(briefPath)
    expect(factsRaw).not.toContain('sk_live_TestShouldBeRedacted12345678')
    expect(briefRaw).not.toContain('sk_live_TestShouldBeRedacted12345678')
  })
})

describe('dispatch', () => {
  beforeEach(async () => {
    await runStop({ cwd: tmp, transcript_path: fixtureAbs })
  })

  it('dispatch sessionstart with source:clear returns hookSpecificOutput JSON', async () => {
    const out = await dispatch('sessionstart', { cwd: tmp, source: 'clear' })
    expect(out).not.toBe('')
    const parsed = JSON.parse(out)
    expect(parsed.hookSpecificOutput).toBeDefined()
    expect(parsed.hookSpecificOutput.additionalContext).toBeTruthy()
  })

  it('dispatch stop returns empty string', async () => {
    const out = await dispatch('stop', { cwd: tmp, transcript_path: fixtureAbs })
    expect(out).toBe('')
  })

  it('dispatch precompact returns empty string', async () => {
    const out = await dispatch('precompact', { cwd: tmp, transcript_path: fixtureAbs })
    expect(out).toBe('')
  })

  it('dispatch handoff returns empty string', async () => {
    const out = await dispatch('handoff', { cwd: tmp, transcript_path: fixtureAbs })
    expect(out).toBe('')
  })

  it('dispatch unknown command returns empty string', async () => {
    const out = await dispatch('unknown', { cwd: tmp })
    expect(out).toBe('')
  })
})
