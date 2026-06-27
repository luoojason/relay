/**
 * Fixture-driven tests for the five extraction-quality improvements.
 *
 * 1. FAILED COMMANDS WITH ERRORS — cmd + error text survive into the brief
 * 2. USER CONSTRAINTS / PREFERENCES — extended keywords + dedup
 * 3. GOAL / NEXT-STEP — goal frozen on first message; nextStep updated
 * 4. FILE + CHANGE FIDELITY — dedup by path with recency in the brief
 * 5. ROBUSTNESS — unusual event shapes handled gracefully
 *
 * All tests are offline (no live model calls).
 */
import { describe, it, expect } from 'vitest'
import { extractFacts } from '../src/extract.js'
import { assembleBrief, deduplicateChangesByFile } from '../src/assemble.js'
import { parseEvents } from '../src/transcript.js'
import type { TranscriptEvent, Facts } from '../src/types.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toolUse(
  tool: string,
  input: Record<string, unknown>,
  id?: string
): TranscriptEvent {
  return { kind: 'tool_use', tool, input, ...(id ? { id } : {}) }
}

function toolResult(
  result: string,
  isError: boolean,
  toolUseId?: string
): TranscriptEvent {
  return {
    kind: 'tool_result',
    result,
    isError,
    ...(toolUseId ? { toolUseId } : {}),
  }
}

function userText(text: string): TranscriptEvent {
  return { kind: 'user', text }
}

function assistantText(text: string): TranscriptEvent {
  return { kind: 'assistant', text }
}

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

// ---------------------------------------------------------------------------
// 1. FAILED COMMANDS WITH ERRORS
// ---------------------------------------------------------------------------

describe('Improvement 1 — failed commands capture error output', () => {
  it('captures error text from a failed Bash command via id-based correlation', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npm test' }, 'tu_1'),
      toolResult(
        'Error: Cannot find module "lodash"\n  at Object.<anonymous> (src/main.ts:3:1)',
        true,
        'tu_1'
      ),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.failed).toBe(true)
    expect(facts.commands[0]!.error).toBeDefined()
    expect(facts.commands[0]!.error).toContain('Cannot find module')
  })

  it('captures error text via adjacency fallback when no id is present', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npx tsc --noEmit' }),
      toolResult(
        'src/extract.ts(5,3): error TS2304: Cannot find name "x"',
        true
      ),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.failed).toBe(true)
    expect(facts.commands[0]!.error).toBeDefined()
    expect(facts.commands[0]!.error).toContain('TS2304')
  })

  it('captures error text for one of two parallel commands without mis-attributing', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'run-A' }, 'tu_A'),
      toolUse('Bash', { command: 'run-B' }, 'tu_B'),
      toolResult('A succeeded', false, 'tu_A'),
      toolResult('B exploded: exit 137 OOM', true, 'tu_B'),
    ]
    const facts = extractFacts(events)
    const a = facts.commands.find(c => c.cmd === 'run-A')!
    const b = facts.commands.find(c => c.cmd === 'run-B')!
    expect(a.failed).toBe(false)
    expect(a.error).toBeUndefined()
    expect(b.failed).toBe(true)
    expect(b.error).toContain('exit 137')
  })

  it('error field is absent when command succeeds', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'git status' }, 'tu_3'),
      toolResult('nothing to commit', false, 'tu_3'),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.failed).toBe(false)
    expect(facts.commands[0]!.error).toBeUndefined()
  })

  it('error text is truncated to <=203 chars (200 + ellipsis)', () => {
    const longError = 'E'.repeat(300)
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npm test' }, 'tu_4'),
      toolResult(longError, true, 'tu_4'),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.error).toBeDefined()
    expect(facts.commands[0]!.error!.length).toBeLessThanOrEqual(203)
  })

  it('brief shows error detail in Commands section for a failed command', () => {
    const facts = emptyFacts()
    facts.commands.push({
      cmd: 'npx tsc --noEmit',
      kind: 'build',
      failed: true,
      error: 'src/foo.ts(2,1): error TS2304: Cannot find name "bar"',
    })
    const brief = assembleBrief(facts, '', '')
    const cmdIdx = brief.indexOf('## Commands')
    const after = brief.slice(cmdIdx)
    expect(after).toContain('FAILED')
    expect(after).toContain('Cannot find name')
  })

  it('brief shows only FAILED (no colon) when error text is absent', () => {
    const facts = emptyFacts()
    facts.commands.push({ cmd: 'npm test', kind: 'test', failed: true })
    const brief = assembleBrief(facts, '', '')
    const cmdIdx = brief.indexOf('## Commands')
    const after = brief.slice(cmdIdx)
    expect(after).toContain('FAILED')
    // No colon or extra details since error is missing
    expect(after).not.toContain('FAILED:')
  })
})

// ---------------------------------------------------------------------------
// 2. USER CONSTRAINTS / PREFERENCES
// ---------------------------------------------------------------------------

describe('Improvement 2 — constraint extraction: extended keywords + dedup', () => {
  it('captures "avoid" phrasings', () => {
    const facts = extractFacts([
      userText('Avoid using var declarations anywhere in this codebase'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('Avoid')
  })

  it('captures "ensure" phrasings', () => {
    const facts = extractFacts([
      userText('Ensure all tests pass before committing any changes to main'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('Ensure')
  })

  it('captures "should not" phrasings', () => {
    const facts = extractFacts([
      userText('You should not modify the database schema file directly'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('should not')
  })

  it('captures "require" phrasings', () => {
    const facts = extractFacts([
      userText('Require TypeScript strict mode for all new source files'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    // Preservation of original case: the captured sentence starts with 'Require'
    expect(facts.constraints[0]!.toLowerCase()).toContain('require')
  })

  it('captures "make sure" phrasings', () => {
    const facts = extractFacts([
      userText('Make sure to add JSDoc comments for every exported function'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('Make sure')
  })

  it('captures unicode smart-apostrophe in "don’t"', () => {
    // Users on macOS often type with smart quotes; the constraint must be captured.
    const facts = extractFacts([
      userText('Don’t use the legacy authentication API in any new modules'),
    ])
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('Don')
  })

  it('deduplicates identical constraints from repeated user messages', () => {
    const constraint = 'always use TypeScript strict mode for all new files here'
    const events: TranscriptEvent[] = [
      userText(constraint),
      userText(constraint),
    ]
    const facts = extractFacts(events)
    const count = facts.constraints.filter(c =>
      c.toLowerCase().includes('strict mode')
    ).length
    expect(count).toBe(1)
  })

  it('deduplicates across accumulation (prev + new events)', () => {
    const constraint = 'never commit secrets to the repository or any config file'
    const prev = extractFacts([userText(constraint)])
    const result = extractFacts([userText(constraint)], prev)
    const count = result.constraints.filter(c =>
      c.toLowerCase().includes('commit secrets')
    ).length
    expect(count).toBe(1)
  })

  it('does not deduplicate genuinely distinct constraints with the same keyword', () => {
    const events: TranscriptEvent[] = [
      userText('never use var declarations in new source files'),
      userText('never mutate function arguments directly inside the function'),
    ]
    const facts = extractFacts(events)
    // Both are distinct constraints; both should be captured
    expect(facts.constraints.length).toBeGreaterThanOrEqual(2)
    expect(facts.constraints.some(c => c.includes('var'))).toBe(true)
    expect(facts.constraints.some(c => c.includes('mutate'))).toBe(true)
  })

  // Negative fixture: plain descriptive text must not produce false constraints
  it('(negative) plain descriptive user text without constraint keywords is not captured', () => {
    const facts = extractFacts([
      userText(
        'The bug appears to be in the authentication module where tokens expire unexpectedly during refresh'
      ),
    ])
    expect(facts.constraints).toHaveLength(0)
  })

  // Negative fixture: imperative-sounding text without the specific keywords
  it('(negative) generic instructions without the target keywords are not captured', () => {
    const facts = extractFacts([
      userText('Please fix the login button and update the styling for the navbar'),
    ])
    expect(facts.constraints).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// 3. GOAL / NEXT-STEP
// ---------------------------------------------------------------------------

describe('Improvement 3 — nextStep: tracks most recent substantial user directive', () => {
  it('sets nextStep from a substantial user message (>=10 words)', () => {
    const msg =
      'Please refactor the authentication flow to use JWT tokens instead of sessions'
    const facts = extractFacts([userText(msg)])
    expect(facts.nextStep).toBeDefined()
    expect(facts.nextStep).toContain('refactor')
  })

  it('nextStep and goal are both set from the first long message', () => {
    // 15 words — exactly at the goal threshold so both fields are populated.
    const msg =
      'Build the initial REST API with user authentication and CRUD operations for all user resources'
    const facts = extractFacts([userText(msg)])
    expect(facts.goal).toBe(msg.slice(0, 300))
    expect(facts.nextStep).toBe(msg.slice(0, 300))
  })

  it('nextStep updates to the latest user directive while goal stays frozen', () => {
    // 15-word first message so goal is captured; second message updates nextStep only.
    const first =
      'Build the initial REST API with user authentication and CRUD operations for all user resources'
    const second =
      'Now add rate limiting middleware to all the public API endpoints please and thank you'
    const events: TranscriptEvent[] = [
      userText(first),
      assistantText('Got it, implementing the API.'),
      userText(second),
    ]
    const facts = extractFacts(events)
    expect(facts.goal).toContain('authentication')    // frozen at first message
    expect(facts.nextStep).toContain('rate limiting') // updated to second message
  })

  it('nextStep carries forward from prev when no new substantial message arrives', () => {
    const msg =
      'Implement the full OAuth2 authentication flow with refresh tokens and scopes'
    const prev = extractFacts([userText(msg)])
    // Short follow-up that is <10 words — should not overwrite nextStep
    const result = extractFacts([userText('ok great thanks')], prev)
    expect(result.nextStep).toBe(prev.nextStep)
  })

  it('nextStep is updated across accumulation when a new directive arrives', () => {
    // 15-word first message so goal is set; second message only updates nextStep.
    const first =
      'Build the initial REST API with user authentication and CRUD operations for all user resources'
    const second =
      'Now please add input validation middleware to the POST and PUT routes for safety'
    const prev = extractFacts([userText(first)])
    const result = extractFacts([userText(second)], prev)
    expect(result.goal).toContain('authentication') // goal unchanged
    expect(result.nextStep).toContain('validation') // nextStep updated
  })

  it('brief shows nextStep as "Latest directive" when it differs from goal', () => {
    const facts = emptyFacts()
    facts.goal =
      'Build the initial REST API with user auth and CRUD for the project.'
    facts.nextStep =
      'Now add rate limiting middleware to all the public API endpoints please.'
    const brief = assembleBrief(facts, '', '')
    const goalIdx = brief.indexOf('## Goal')
    const nextSectionIdx = brief.indexOf('\n##', goalIdx + 1)
    const goalSection = brief.slice(goalIdx, nextSectionIdx > goalIdx ? nextSectionIdx : undefined)
    expect(goalSection).toContain('Latest directive')
    expect(goalSection).toContain('rate limiting')
    expect(goalSection).toContain('Build the initial REST API') // original goal still present
  })

  it('brief omits "Latest directive" when nextStep equals goal', () => {
    const goal = 'Build the initial REST API with user auth and CRUD for the project.'
    const facts = emptyFacts()
    facts.goal = goal
    facts.nextStep = goal  // same — no separate annotation needed
    const brief = assembleBrief(facts, '', '')
    expect(brief).not.toContain('Latest directive')
  })

  it('short acknowledgement "ok thanks, looks good" does NOT become nextStep', () => {
    const facts = extractFacts([userText('ok thanks, looks good')])
    expect(facts.nextStep).toBeUndefined()
  })

  it('short directive "Now add a refresh-token expiry check to validate()" DOES become nextStep', () => {
    // 8 words — below old 10-word threshold but is a clear imperative directive
    const directive = 'Now add a refresh-token expiry check to validate()'
    const facts = extractFacts([userText(directive)])
    expect(facts.nextStep).toBeDefined()
    expect(facts.nextStep).toContain('refresh-token')
  })

  it('brief shows nextStep as the goal body when no goal was set', () => {
    // Session started with short messages so goal was never triggered; nextStep
    // should still surface in the Goal section.
    const facts = emptyFacts()
    facts.nextStep =
      'Now add the constraint validation middleware to the Express router here.'
    const brief = assembleBrief(facts, '', '')
    const goalIdx = brief.indexOf('## Goal')
    const after = brief.slice(goalIdx, goalIdx + 200)
    expect(after).toContain('constraint validation')
    expect(after).not.toContain('_not yet defined_')
  })
})

// ---------------------------------------------------------------------------
// 4. FILE + CHANGE FIDELITY — dedup by path with recency
// ---------------------------------------------------------------------------

describe('Improvement 4 — file change deduplication in brief', () => {
  it('deduplicateChangesByFile keeps only the most recent change per file', () => {
    const changes = [
      { file: 'src/auth.ts', anchor: 'first-old', change: 'first-new' },
      { file: 'src/auth.ts', anchor: 'second-old', change: 'second-new-latest' },
    ]
    const result = deduplicateChangesByFile(changes)
    expect(result).toHaveLength(1)
    expect(result[0]!.change).toBe('second-new-latest')
  })

  it('deduplicateChangesByFile preserves distinct files', () => {
    const changes = [
      { file: 'src/a.ts', anchor: 'old-a', change: 'new-a' },
      { file: 'src/b.ts', anchor: 'old-b', change: 'new-b' },
    ]
    const result = deduplicateChangesByFile(changes)
    expect(result).toHaveLength(2)
    expect(result.some(c => c.file === 'src/a.ts')).toBe(true)
    expect(result.some(c => c.file === 'src/b.ts')).toBe(true)
  })

  it('deduplicateChangesByFile preserves last-occurrence order', () => {
    // a, b, a  →  deduped should be [b, a] (b's last occurrence is position 1, a's is position 2)
    const changes = [
      { file: 'src/a.ts', anchor: 'a-old-1', change: 'a-new-1' },
      { file: 'src/b.ts', anchor: 'b-old',   change: 'b-new'   },
      { file: 'src/a.ts', anchor: 'a-old-2', change: 'a-new-2' },
    ]
    const result = deduplicateChangesByFile(changes)
    expect(result).toHaveLength(2)
    expect(result[0]!.file).toBe('src/b.ts')
    expect(result[1]!.file).toBe('src/a.ts')
    expect(result[1]!.change).toBe('a-new-2') // latest change for a.ts
  })

  it('brief shows only the most recent change per file in Recent changes section', () => {
    const facts = emptyFacts()
    facts.changes.push({ file: 'src/auth.ts', anchor: 'old-anchor-v1', change: 'first-change-discarded' })
    facts.changes.push({ file: 'src/auth.ts', anchor: 'old-anchor-v2', change: 'second-change-kept' })
    const brief = assembleBrief(facts, '', '')
    const changesIdx = brief.indexOf('## Recent changes')
    const nextHeaderIdx = brief.indexOf('\n##', changesIdx + 1)
    const changesSection = brief.slice(changesIdx, nextHeaderIdx > changesIdx ? nextHeaderIdx : undefined)
    // Only one entry for auth.ts
    const authOccurrences = (changesSection.match(/src\/auth\.ts/g) ?? []).length
    expect(authOccurrences).toBe(1)
    // Latest change is shown
    expect(changesSection).toContain('second-change-kept')
    // Stale change is not shown
    expect(changesSection).not.toContain('first-change-discarded')
  })

  it('brief with 3 edits to same file only shows the last one', () => {
    const facts = emptyFacts()
    for (let i = 1; i <= 3; i++) {
      facts.changes.push({ file: 'src/index.ts', anchor: `old-${i}`, change: `change-${i}` })
    }
    const brief = assembleBrief(facts, '', '')
    const changesIdx = brief.indexOf('## Recent changes')
    const nextHeaderIdx = brief.indexOf('\n##', changesIdx + 1)
    const changesSection = brief.slice(changesIdx, nextHeaderIdx > changesIdx ? nextHeaderIdx : undefined)
    const indexOccurrences = (changesSection.match(/src\/index\.ts/g) ?? []).length
    expect(indexOccurrences).toBe(1)
    expect(changesSection).toContain('change-3')
    expect(changesSection).not.toContain('change-1')
    expect(changesSection).not.toContain('change-2')
  })

  it('does not over-deduplicate: files with different paths remain separate', () => {
    const facts = emptyFacts()
    facts.changes.push({ file: 'src/a.ts', anchor: 'old-a', change: 'new-a' })
    facts.changes.push({ file: 'src/b.ts', anchor: 'old-b', change: 'new-b' })
    facts.changes.push({ file: 'src/c.ts', anchor: 'old-c', change: 'new-c' })
    const brief = assembleBrief(facts, '', '')
    expect(brief).toContain('new-a')
    expect(brief).toContain('new-b')
    expect(brief).toContain('new-c')
  })
})

// ---------------------------------------------------------------------------
// 5. ROBUSTNESS — unusual event shapes handled gracefully
// ---------------------------------------------------------------------------

describe('Improvement 5 — robustness against unusual transcript shapes', () => {
  it('thinking blocks are skipped by parseEvents (not emitted as empty text events)', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Let me reason through this step by step.' },
          { type: 'text', text: 'I will implement the feature now.' },
        ],
      },
    })
    const events = parseEvents(jsonl)
    const assistantEvents = events.filter(e => e.kind === 'assistant')
    // Only the text block should produce an assistant event (thinking is skipped)
    expect(assistantEvents).toHaveLength(1)
    expect(assistantEvents[0]!.text).toBe('I will implement the feature now.')
  })

  it('thinking blocks do not inflate turnCount', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Internal model reasoning.' },
          { type: 'text', text: 'My visible response to the user.' },
        ],
      },
    })
    const events = parseEvents(jsonl)
    const facts = extractFacts(events)
    // One assistant text event → turnCount 1, NOT 2 (thinking skipped)
    expect(facts.turnCount).toBe(1)
  })

  it('tool_result with array content extracts text correctly', () => {
    const jsonl = JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            is_error: false,
            content: [
              { type: 'text', text: 'File written successfully.' },
              { type: 'text', text: '5 tests passed, 0 failed.' },
            ],
          },
        ],
      },
    })
    const events = parseEvents(jsonl)
    const tr = events.find(e => e.kind === 'tool_result')
    expect(tr).toBeDefined()
    expect(tr!.result).toContain('File written successfully')
    expect(tr!.result).toContain('5 tests passed')
  })

  it('tool_result with array content marks isError correctly', () => {
    const jsonl = JSON.stringify({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            is_error: true,
            content: [
              { type: 'text', text: 'Process exited with code 1.' },
            ],
          },
        ],
      },
    })
    const events = parseEvents(jsonl)
    const tr = events.find(e => e.kind === 'tool_result')
    expect(tr).toBeDefined()
    expect(tr!.isError).toBe(true)
    expect(tr!.result).toContain('Process exited with code 1')
  })

  it('does not crash on tool_use with entirely missing input fields', () => {
    const events: TranscriptEvent[] = [
      { kind: 'tool_use', tool: 'Edit', input: {} },
      { kind: 'tool_use', tool: 'Bash', input: {} },
    ]
    expect(() => extractFacts(events)).not.toThrow()
    const facts = extractFacts(events)
    // No file_path → no file recorded
    expect(facts.files).toHaveLength(0)
    // Bash with empty command string still records a command entry
    expect(facts.commands).toHaveLength(1)
  })

  it('does not crash on tool_result with undefined result', () => {
    const events: TranscriptEvent[] = [
      { kind: 'tool_result', isError: true },
      { kind: 'tool_result', isError: false },
    ]
    expect(() => extractFacts(events)).not.toThrow()
    // First is an error with empty text — records nothing meaningful
    const facts = extractFacts(events)
    // An empty error string should not be pushed to errors
    expect(facts.errors.every(e => e.length > 0)).toBe(true)
  })

  it('does not crash on unknown block types in transcript', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'unknown_future_block_type', data: { nested: true } },
          { type: 'text', text: 'Normal response text here.' },
        ],
      },
    })
    expect(() => parseEvents(jsonl)).not.toThrow()
    const events = parseEvents(jsonl)
    const textEvents = events.filter(e => e.text === 'Normal response text here.')
    expect(textEvents).toHaveLength(1)
  })

  it('multiple tool_use + tool_result blocks in one turn all parse correctly', () => {
    // A single assistant turn containing two tool calls (common for parallel execution)
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Edit', id: 'tu_x', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y' } },
          { type: 'tool_use', name: 'Bash', id: 'tu_y', input: { command: 'npm test' } },
        ],
      },
    })
    const events = parseEvents(jsonl)
    const editEvent = events.find(e => e.kind === 'tool_use' && e.tool === 'Edit')
    const bashEvent = events.find(e => e.kind === 'tool_use' && e.tool === 'Bash')
    expect(editEvent).toBeDefined()
    expect(bashEvent).toBeDefined()
    expect(editEvent!.id).toBe('tu_x')
    expect(bashEvent!.id).toBe('tu_y')
  })
})
