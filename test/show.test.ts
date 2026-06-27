import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runShow } from '../src/show.js'
import { dispatch } from '../src/cli.js'
import type { Facts } from '../src/types.js'

let tmpDir: string

const SAMPLE_FACTS: Facts = {
  files: [
    { path: 'src/app.ts', ops: ['Read', 'Edit', 'Edit'], order: 0 },
    { path: 'src/types.ts', ops: ['Write'], order: 1 },
  ],
  changes: [
    { file: 'src/app.ts', anchor: 'old code', change: 'new code' },
    { file: 'src/app.ts', anchor: 'another old', change: 'another new' },
    { file: 'src/types.ts', anchor: '(new file)', change: 'export interface Foo {}' },
  ],
  commands: [
    { cmd: 'npm test', kind: 'test', failed: false },
    { cmd: 'tsc --noEmit', kind: 'build', failed: true },
  ],
  errors: ['TypeError: cannot read property of undefined'],
  todos: [{ content: 'fix the type error', status: 'pending' }],
  constraints: ['always use TypeScript strict mode'],
  turnCount: 4,
  goal: 'Implement the relay show subcommand with text and json output',
}

const SAMPLE_JOURNAL = '- switched to appendFile for atomic writes\n- removed dead branch field\n'
const SAMPLE_BRIEF = '## Goal\nImplement relay show\n\n## Files in play\n- src/app.ts\n'

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'relay-show-'))
})

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

async function seedRelay(dir: string, opts?: { facts?: Facts | null; journal?: string; brief?: string }): Promise<void> {
  const relayDir = join(dir, '.relay')
  await mkdir(relayDir, { recursive: true })
  if (opts?.facts !== null) {
    const facts = opts?.facts ?? SAMPLE_FACTS
    await writeFile(join(relayDir, 'facts.json'), JSON.stringify(facts, null, 2), 'utf8')
  }
  if (opts?.journal !== undefined) {
    await writeFile(join(relayDir, 'journal.md'), opts.journal, 'utf8')
  }
  if (opts?.brief !== undefined) {
    await writeFile(join(relayDir, 'brief.md'), opts.brief, 'utf8')
  }
}

// ---------------------------------------------------------------------------
// Empty / missing dir handling
// ---------------------------------------------------------------------------

describe('runShow — missing .relay dir', () => {
  it('text format: returns a clear no-state message without throwing', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('No relay state yet')
    expect(output).toContain('.relay')
  })

  it('json format: returns JSON with hasFacts: false', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const parsed = JSON.parse(output) as { hasFacts: boolean; relayDir: string }
    expect(parsed.hasFacts).toBe(false)
    expect(parsed.relayDir).toContain('.relay')
  })

  it('does not throw for missing dir (exit 0 semantics)', async () => {
    await expect(runShow(tmpDir)).resolves.not.toThrow()
  })
})

describe('runShow — .relay dir exists but no facts.json', () => {
  beforeEach(async () => {
    await seedRelay(tmpDir, { facts: null })
  })

  it('text format: reports no facts captured', async () => {
    const output = await runShow(tmpDir)
    expect(output).toMatch(/no facts/i)
  })

  it('json format: returns hasFacts: false', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const parsed = JSON.parse(output) as { hasFacts: boolean }
    expect(parsed.hasFacts).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Text format — content verification
// ---------------------------------------------------------------------------

describe('runShow — text format with full state', () => {
  beforeEach(async () => {
    await seedRelay(tmpDir, { facts: SAMPLE_FACTS, journal: SAMPLE_JOURNAL, brief: SAMPLE_BRIEF })
  })

  it('includes the relay dir path', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('.relay')
  })

  it('shows the goal', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain(SAMPLE_FACTS.goal!)
  })

  it('shows file paths with op counts', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('src/app.ts')
    expect(output).toContain('src/types.ts')
  })

  it('shows files with correct op and change counts for app.ts', async () => {
    const output = await runShow(tmpDir)
    // app.ts has 3 ops and 2 changes
    expect(output).toMatch(/src\/app\.ts\s+\(3 ops, 2 changes\)/)
  })

  it('shows files with correct op and change counts for types.ts', async () => {
    const output = await runShow(tmpDir)
    // types.ts has 1 op and 1 change
    expect(output).toMatch(/src\/types\.ts\s+\(1 ops, 1 changes\)/)
  })

  it('shows journal entries', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('appendFile')
    expect(output).toContain('dead branch field')
  })

  it('shows constraints', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('always use TypeScript strict mode')
  })

  it('shows recent commands', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('npm test')
    expect(output).toContain('tsc --noEmit')
  })

  it('marks failed commands', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('FAILED')
  })

  it('shows recent errors', async () => {
    const output = await runShow(tmpDir)
    expect(output).toContain('TypeError')
  })

  it('shows brief char and token counts', async () => {
    const output = await runShow(tmpDir)
    const chars = SAMPLE_BRIEF.length
    expect(output).toContain(`${chars} chars`)
    expect(output).toContain('tokens')
  })
})

// ---------------------------------------------------------------------------
// JSON format
// ---------------------------------------------------------------------------

describe('runShow — json format with full state', () => {
  beforeEach(async () => {
    await seedRelay(tmpDir, { facts: SAMPLE_FACTS, journal: SAMPLE_JOURNAL, brief: SAMPLE_BRIEF })
  })

  it('returns valid JSON', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    expect(() => JSON.parse(output)).not.toThrow()
  })

  it('json has hasFacts: true', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { hasFacts: boolean }
    expect(r.hasFacts).toBe(true)
  })

  it('json goal matches facts', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { goal: string }
    expect(r.goal).toBe(SAMPLE_FACTS.goal)
  })

  it('json filesWithChanges reflects correct counts', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { filesWithChanges: Array<{ path: string; touchCount: number; changeCount: number }> }
    const appTs = r.filesWithChanges.find(f => f.path === 'src/app.ts')
    expect(appTs).toBeDefined()
    expect(appTs!.touchCount).toBe(3)
    expect(appTs!.changeCount).toBe(2)
  })

  it('json journalEntries matches journal lines', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { journalEntries: string[] }
    expect(r.journalEntries).toHaveLength(2)
    expect(r.journalEntries[0]).toContain('appendFile')
  })

  it('json briefChars matches brief file length', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { briefChars: number }
    expect(r.briefChars).toBe(SAMPLE_BRIEF.length)
  })

  it('json constraints matches facts.constraints', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { constraints: string[] }
    expect(r.constraints).toEqual(SAMPLE_FACTS.constraints)
  })

  it('json recentErrors reflects facts.errors', async () => {
    const output = await runShow(tmpDir, { format: 'json' })
    const r = JSON.parse(output) as { recentErrors: string[] }
    expect(r.recentErrors[0]).toContain('TypeError')
  })
})

// ---------------------------------------------------------------------------
// dispatch() integration
// ---------------------------------------------------------------------------

describe('dispatch show / doctor', () => {
  it('dispatch show returns non-empty text for a seeded relay dir', async () => {
    await seedRelay(tmpDir, { facts: SAMPLE_FACTS, journal: SAMPLE_JOURNAL, brief: SAMPLE_BRIEF })
    const output = await dispatch('show', { cwd: tmpDir })
    expect(output.trim().length).toBeGreaterThan(0)
    expect(output).toContain('relay state')
  })

  it('dispatch doctor is an alias for show', async () => {
    await seedRelay(tmpDir, { facts: SAMPLE_FACTS, journal: SAMPLE_JOURNAL, brief: SAMPLE_BRIEF })
    const showOut = await dispatch('show', { cwd: tmpDir })
    const doctorOut = await dispatch('doctor', { cwd: tmpDir })
    expect(doctorOut).toBe(showOut)
  })

  it('dispatch show on empty dir returns no-state message', async () => {
    const output = await dispatch('show', { cwd: tmpDir })
    expect(output).toContain('No relay state yet')
  })
})

// ---------------------------------------------------------------------------
// Text render: failed command error detail
// ---------------------------------------------------------------------------

describe('runShow — text format: failed command error detail', () => {
  it('shows error detail in text render for a failed command with error text', async () => {
    const factsWithError: Facts = {
      ...SAMPLE_FACTS,
      commands: [
        { cmd: 'npm test', kind: 'test', failed: false },
        { cmd: 'tsc --noEmit', kind: 'build', failed: true, error: 'src/foo.ts(2,1): error TS2304: Cannot find name "bar"' },
      ],
    }
    await seedRelay(tmpDir, { facts: factsWithError, journal: SAMPLE_JOURNAL, brief: SAMPLE_BRIEF })
    const output = await runShow(tmpDir)
    expect(output).toContain('TS2304')
  })
})
