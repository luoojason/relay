import { describe, it, expect } from 'vitest'
import { estimateTokens, assembleBrief } from '../src/assemble.js'
import type { Facts } from '../src/types.js'

function emptyFacts(): Facts {
  return {
    files: [],
    changes: [],
    commands: [],
    errors: [],
    todos: [],
    constraints: [],
    turnCount: 0,
  }
}

describe('estimateTokens', () => {
  it('returns ceil(length/4)', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('a'.repeat(100))).toBe(25)
  })
})

describe('assembleBrief', () => {
  it('contains all 7 section headers', () => {
    const brief = assembleBrief(emptyFacts(), '', '')
    expect(brief).toMatch(/## Goal/m)
    expect(brief).toMatch(/## Current task/m)
    expect(brief).toMatch(/## Files in play/m)
    expect(brief).toMatch(/## Recent changes/m)
    expect(brief).toMatch(/## Decisions/m)
    expect(brief).toMatch(/## Gotchas/m)
    expect(brief).toMatch(/## Commands/m)
  })

  it('includes file paths verbatim from facts.files', () => {
    const facts = emptyFacts()
    facts.files.push({ path: 'src/special-path/file.ts', ops: ['Edit'], order: 0 })
    const brief = assembleBrief(facts, '', '')
    expect(brief).toContain('src/special-path/file.ts')
  })

  it('includes change records', () => {
    const facts = emptyFacts()
    facts.changes.push({ file: 'src/main.ts', anchor: 'const old', change: 'const new' })
    const brief = assembleBrief(facts, '', '')
    expect(brief).toContain('src/main.ts')
    expect(brief).toContain('const new')
  })

  it('includes commands', () => {
    const facts = emptyFacts()
    facts.commands.push({ cmd: 'npm test', kind: 'test', failed: false })
    const brief = assembleBrief(facts, '', '')
    expect(brief).toContain('npm test')
  })

  it('includes errors under Gotchas', () => {
    const facts = emptyFacts()
    facts.errors.push('Module not found: something')
    const brief = assembleBrief(facts, '', '')
    const gotchasIdx = brief.indexOf('## Gotchas')
    const afterGotchas = brief.slice(gotchasIdx)
    expect(afterGotchas).toContain('Module not found: something')
  })

  it('includes todos', () => {
    const facts = emptyFacts()
    facts.todos.push({ content: 'finish the feature', status: 'pending' })
    const brief = assembleBrief(facts, '', '')
    expect(brief).toContain('finish the feature')
  })

  it('includes journal lines under Decisions', () => {
    const journal = '- decided to use ESM\n- chose vitest over jest\n'
    const brief = assembleBrief(emptyFacts(), journal, '')
    const decisionsIdx = brief.indexOf('## Decisions')
    const afterDecisions = brief.slice(decisionsIdx)
    expect(afterDecisions).toContain('decided to use ESM')
  })

  it('includes lastSummary text somewhere in the brief', () => {
    const brief = assembleBrief(emptyFacts(), '', 'The project goal is to build a relay plugin.')
    expect(brief).toContain('relay plugin')
  })

  it('uses facts.goal in the Goal section when set', () => {
    const facts = emptyFacts()
    facts.goal = 'Build an authentication service with JWT support and OAuth2 integration.'
    const brief = assembleBrief(facts, '', '')
    const goalIdx = brief.indexOf('## Goal')
    const after = brief.slice(goalIdx, goalIdx + 200)
    expect(after).toContain('authentication service')
    expect(after).not.toContain('_not yet defined_')
  })

  it('falls back to _not yet defined_ when neither goal nor lastSummary is set', () => {
    const brief = assembleBrief(emptyFacts(), '', '')
    expect(brief).toContain('_not yet defined_')
  })

  it('prefers facts.goal over lastSummary when both are present', () => {
    const facts = emptyFacts()
    facts.goal = 'Extracted from transcript: the real task description here for testing.'
    const brief = assembleBrief(facts, '', 'Summary goal that should be superseded by facts.goal.')
    expect(brief).toContain('Extracted from transcript')
    // lastSummary first line is the goal only when facts.goal is absent
  })

  it('truncates to budget and appends truncation marker', () => {
    const facts = emptyFacts()
    // Add many files to push us over budget
    for (let i = 0; i < 50; i++) {
      facts.files.push({ path: `src/very/long/path/component-${i}.ts`, ops: ['Edit', 'Read'], order: i })
      facts.changes.push({ file: `src/very/long/path/component-${i}.ts`, anchor: 'anchor text here', change: 'change text here in the record' })
    }
    const brief = assembleBrief(facts, '', '', { tokenBudget: 200 })
    expect(estimateTokens(brief)).toBeLessThanOrEqual(250)
    expect(brief).toContain('truncated to fit budget')
  })

  it('does not append truncation marker when under budget', () => {
    const brief = assembleBrief(emptyFacts(), '', '', { tokenBudget: 3000 })
    expect(brief).not.toContain('truncated to fit budget')
  })

  it('includes user constraints under Gotchas', () => {
    const facts = emptyFacts()
    facts.constraints.push('never call fetch directly')
    const brief = assembleBrief(facts, '', '')
    const gotchasIdx = brief.indexOf('## Gotchas')
    const afterGotchas = brief.slice(gotchasIdx)
    expect(afterGotchas).toContain('never call fetch directly')
  })

  it('keeps constraint and decision over a large file dump under a tight budget', () => {
    const facts = emptyFacts()
    for (let i = 0; i < 50; i++) {
      facts.files.push({ path: `src/area/component-${i}.ts`, ops: ['Edit', 'Read'], order: i })
    }
    facts.constraints.push('never commit secrets to the repo')
    const journal = '- decided to use a FileHandle for incremental reads\n'
    const brief = assembleBrief(facts, journal, '', { tokenBudget: 150 })
    expect(brief).toContain('never commit secrets to the repo')
    expect(brief).toContain('decided to use a FileHandle')
  })

  it('a bloated Decisions block does not starve Gotchas or Commands under tight budget', () => {
    // Reproduce the starvation bug: Decisions gets many lines, budget is tight,
    // previously Gotchas and Commands were silently dropped.
    const facts = emptyFacts()
    facts.errors.push('TypeScript error: cannot find module "foo"')
    facts.commands.push({ cmd: 'npm test', kind: 'test', failed: true })

    const bigJournal = Array.from({ length: 30 }, (_, i) => `- decision line ${i + 1}`).join('\n')

    // Budget tight enough that the full journal strains it but Gotchas+Commands must survive.
    const brief = assembleBrief(facts, bigJournal, '', { tokenBudget: 300 })
    expect(brief).toContain('## Gotchas')
    expect(brief).toContain('cannot find module')
    expect(brief).toContain('## Commands')
    expect(brief).toContain('npm test')
  })

  it('sections appear in the correct order', () => {
    const brief = assembleBrief(emptyFacts(), '', '')
    const order = ['## Goal', '## Current task', '## Files in play', '## Recent changes', '## Decisions', '## Gotchas', '## Commands']
    let prevIdx = -1
    for (const header of order) {
      const idx = brief.indexOf(header)
      expect(idx).toBeGreaterThan(prevIdx)
      prevIdx = idx
    }
  })
})
