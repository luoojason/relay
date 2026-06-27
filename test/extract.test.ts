import { describe, it, expect } from 'vitest'
import { extractFacts } from '../src/extract.js'
import type { TranscriptEvent } from '../src/types.js'

function toolUse(tool: string, input: Record<string, unknown>): TranscriptEvent {
  return { kind: 'tool_use', tool, input }
}

function toolResult(result: string, isError: boolean): TranscriptEvent {
  return { kind: 'tool_result', result, isError }
}

function userText(text: string): TranscriptEvent {
  return { kind: 'user', text }
}

function assistantText(text: string): TranscriptEvent {
  return { kind: 'assistant', text }
}

describe('extractFacts - files', () => {
  it('Edit tool_use adds a FileTouch entry', () => {
    const events: TranscriptEvent[] = [
      toolUse('Edit', { file_path: 'src/main.ts', old_string: 'a', new_string: 'b' }),
    ]
    const facts = extractFacts(events)
    expect(facts.files).toHaveLength(1)
    expect(facts.files[0]!.path).toBe('src/main.ts')
    expect(facts.files[0]!.ops).toContain('Edit')
  })

  it('Write tool_use adds a FileTouch entry', () => {
    const events: TranscriptEvent[] = [
      toolUse('Write', { file_path: 'new.ts', content: 'export const x = 1' }),
    ]
    const facts = extractFacts(events)
    expect(facts.files[0]!.path).toBe('new.ts')
    expect(facts.files[0]!.ops).toContain('Write')
  })

  it('Read tool_use adds a FileTouch entry', () => {
    const events: TranscriptEvent[] = [
      toolUse('Read', { file_path: 'README.md' }),
    ]
    const facts = extractFacts(events)
    expect(facts.files[0]!.path).toBe('README.md')
    expect(facts.files[0]!.ops).toContain('Read')
  })

  it('upserts ops for the same path', () => {
    const events: TranscriptEvent[] = [
      toolUse('Read', { file_path: 'foo.ts' }),
      toolUse('Edit', { file_path: 'foo.ts', old_string: 'x', new_string: 'y' }),
    ]
    const facts = extractFacts(events)
    expect(facts.files).toHaveLength(1)
    expect(facts.files[0]!.ops).toEqual(['Read', 'Edit'])
  })
})

describe('extractFacts - changes', () => {
  it('Edit tool_use adds a ChangeRecord with anchor and change', () => {
    const events: TranscriptEvent[] = [
      toolUse('Edit', { file_path: 'src/x.ts', old_string: 'const a = 1', new_string: 'const a = 2' }),
    ]
    const facts = extractFacts(events)
    expect(facts.changes).toHaveLength(1)
    expect(facts.changes[0]!.file).toBe('src/x.ts')
    expect(facts.changes[0]!.anchor).toBe('const a = 1')
    expect(facts.changes[0]!.change).toBe('const a = 2')
  })

  it('Write tool_use adds a ChangeRecord with anchor "(new file)"', () => {
    const events: TranscriptEvent[] = [
      toolUse('Write', { file_path: 'new.ts', content: 'hello world content here' }),
    ]
    const facts = extractFacts(events)
    expect(facts.changes[0]!.anchor).toBe('(new file)')
    expect(facts.changes[0]!.change).toContain('hello world')
  })

  it('anchor is truncated to ~40 chars', () => {
    const longOldString = 'a'.repeat(100)
    const events: TranscriptEvent[] = [
      toolUse('Edit', { file_path: 'f.ts', old_string: longOldString, new_string: 'b' }),
    ]
    const facts = extractFacts(events)
    expect(facts.changes[0]!.anchor.length).toBeLessThanOrEqual(43)
  })

  it('change is truncated to ~120 chars', () => {
    const longNewString = 'z'.repeat(200)
    const events: TranscriptEvent[] = [
      toolUse('Edit', { file_path: 'f.ts', old_string: 'x', new_string: longNewString }),
    ]
    const facts = extractFacts(events)
    expect(facts.changes[0]!.change.length).toBeLessThanOrEqual(123)
  })
})

describe('extractFacts - commands', () => {
  it('Bash tool_use adds a CommandRecord with kind test for npm test', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npm test' }),
    ]
    const facts = extractFacts(events)
    expect(facts.commands).toHaveLength(1)
    expect(facts.commands[0]!.cmd).toBe('npm test')
    expect(facts.commands[0]!.kind).toBe('test')
    expect(facts.commands[0]!.failed).toBe(false)
  })

  it('classifies vitest as test', () => {
    const facts = extractFacts([toolUse('Bash', { command: 'npx vitest run' })])
    expect(facts.commands[0]!.kind).toBe('test')
  })

  it('classifies tsc as build', () => {
    const facts = extractFacts([toolUse('Bash', { command: 'npx tsc --noEmit' })])
    expect(facts.commands[0]!.kind).toBe('build')
  })

  it('classifies npm install as install', () => {
    const facts = extractFacts([toolUse('Bash', { command: 'npm install lodash' })])
    expect(facts.commands[0]!.kind).toBe('install')
  })

  it('classifies git commit as vcs', () => {
    const facts = extractFacts([toolUse('Bash', { command: 'git commit -m "msg"' })])
    expect(facts.commands[0]!.kind).toBe('vcs')
  })

  it('classifies unknown command as other', () => {
    const facts = extractFacts([toolUse('Bash', { command: 'ls -la' })])
    expect(facts.commands[0]!.kind).toBe('other')
  })

  it('sets failed:true when next event is isError tool_result', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npm test' }),
      toolResult('FAIL: tests failed', true),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.failed).toBe(true)
  })

  it('leaves failed:false when next event is non-error tool_result', () => {
    const events: TranscriptEvent[] = [
      toolUse('Bash', { command: 'npm test' }),
      toolResult('all tests pass', false),
    ]
    const facts = extractFacts(events)
    expect(facts.commands[0]!.failed).toBe(false)
  })

  it('correlates result to tool_use by id for parallel commands out of order', () => {
    // Two parallel Bash calls in one turn; results arrive in a separate block
    // list and not adjacent to their calls. Adjacency would mis-attribute B.
    const events: TranscriptEvent[] = [
      { kind: 'tool_use', tool: 'Bash', input: { command: 'run A' }, id: 'tu_A' },
      { kind: 'tool_use', tool: 'Bash', input: { command: 'run B' }, id: 'tu_B' },
      { kind: 'tool_result', result: 'A ok', isError: false, toolUseId: 'tu_A' },
      { kind: 'tool_result', result: 'B blew up', isError: true, toolUseId: 'tu_B' },
    ]
    const facts = extractFacts(events)
    const a = facts.commands.find(c => c.cmd === 'run A')!
    const b = facts.commands.find(c => c.cmd === 'run B')!
    expect(a.failed).toBe(false)
    expect(b.failed).toBe(true)
  })
})

describe('extractFacts - secret redaction', () => {
  it('redacts secrets in a stored Bash command', () => {
    const facts = extractFacts([
      toolUse('Bash', { command: 'export AWS_SECRET_ACCESS_KEY=AKIAEXAMPLE000000000000' }),
    ])
    expect(facts.commands[0]!.cmd).toContain('[REDACTED]')
    expect(facts.commands[0]!.cmd).not.toContain('AKIAEXAMPLE')
  })

  it('redacts secrets inside change records', () => {
    const facts = extractFacts([
      toolUse('Edit', { file_path: 'f.ts', old_string: 'x', new_string: 'API_KEY=topsecretvalue123' }),
    ])
    expect(facts.changes[0]!.change).toContain('[REDACTED]')
    expect(facts.changes[0]!.change).not.toContain('topsecretvalue123')
  })

  it('redacts secrets in error results', () => {
    const facts = extractFacts([
      toolResult('failed with token Bearer abcDEF123ghiJKL456mno', true),
    ])
    expect(facts.errors[0]).toContain('[REDACTED]')
    expect(facts.errors[0]).not.toContain('abcDEF123ghiJKL456mno')
  })
})

describe('extractFacts - errors', () => {
  it('isError tool_result pushes to errors', () => {
    const events: TranscriptEvent[] = [
      toolResult('Something exploded badly', true),
    ]
    const facts = extractFacts(events)
    expect(facts.errors.length).toBeGreaterThan(0)
    expect(facts.errors[0]).toContain('Something exploded')
  })

  it('non-error tool_result does not push to errors', () => {
    const events: TranscriptEvent[] = [
      toolResult('all good', false),
    ]
    const facts = extractFacts(events)
    expect(facts.errors).toHaveLength(0)
  })

  it('error result is truncated to ~160 chars', () => {
    const long = 'e'.repeat(300)
    const events: TranscriptEvent[] = [toolResult(long, true)]
    const facts = extractFacts(events)
    expect(facts.errors[0]!.length).toBeLessThanOrEqual(163)
  })
})

describe('extractFacts - todos', () => {
  it('TodoWrite replaces todos', () => {
    const events: TranscriptEvent[] = [
      toolUse('TodoWrite', { todos: [{ content: 'do the thing', status: 'pending' }] }),
    ]
    const facts = extractFacts(events)
    expect(facts.todos).toHaveLength(1)
    expect(facts.todos[0]!.content).toBe('do the thing')
    expect(facts.todos[0]!.status).toBe('pending')
  })

  it('TodoWrite with empty array clears todos', () => {
    const events: TranscriptEvent[] = [
      toolUse('TodoWrite', { todos: [{ content: 'old', status: 'done' }] }),
      toolUse('TodoWrite', { todos: [] }),
    ]
    const facts = extractFacts(events)
    expect(facts.todos).toHaveLength(0)
  })
})

describe('extractFacts - constraints', () => {
  it('user text with "always" adds to constraints', () => {
    const events: TranscriptEvent[] = [
      userText('always use tabs for indentation'),
    ]
    const facts = extractFacts(events)
    expect(facts.constraints.length).toBeGreaterThan(0)
    expect(facts.constraints[0]).toContain('always use tabs')
  })

  it('user text with "never" adds to constraints', () => {
    const events: TranscriptEvent[] = [
      userText('never use var declarations'),
    ]
    const facts = extractFacts(events)
    expect(facts.constraints.length).toBeGreaterThan(0)
  })

  it('plain user text without keywords does not add constraints', () => {
    const events: TranscriptEvent[] = [
      userText('please fix the bug'),
    ]
    const facts = extractFacts(events)
    expect(facts.constraints).toHaveLength(0)
  })
})

describe('extractFacts - constraint suppression on goal-setting message', () => {
  it('goal-setting message containing "make sure" does NOT produce a constraint', () => {
    // 16 words => triggers goal extraction (>=15); the same message must NOT also become a constraint
    const goalMsg = 'Fix the failing tests and make sure all CI checks pass before merging the pull request'
    const facts = extractFacts([userText(goalMsg)])
    expect(facts.goal).toBeDefined()
    expect(facts.constraints).toHaveLength(0)
  })

  it('standalone "Always use TypeScript" message after goal DOES produce a constraint', () => {
    const goalMsg = 'Fix the failing tests and make sure all CI checks pass before merging the pull request'
    const facts = extractFacts([userText(goalMsg), userText('Always use TypeScript')])
    expect(facts.constraints.some(c => c.includes('Always use TypeScript'))).toBe(true)
  })

  it('standalone "Never use @ts-ignore" message after goal DOES produce a constraint', () => {
    const goalMsg = 'Fix the failing tests and make sure all CI checks pass before merging the pull request'
    const facts = extractFacts([userText(goalMsg), userText('Never use @ts-ignore')])
    expect(facts.constraints.some(c => c.toLowerCase().includes('never use'))).toBe(true)
  })
})

describe('extractFacts - turnCount', () => {
  it('increments turnCount for assistant events', () => {
    const events: TranscriptEvent[] = [
      assistantText('here is my response'),
      assistantText('another response'),
    ]
    const facts = extractFacts(events)
    expect(facts.turnCount).toBe(2)
  })

  it('does not increment for user events', () => {
    const events: TranscriptEvent[] = [
      userText('hello'),
    ]
    const facts = extractFacts(events)
    expect(facts.turnCount).toBe(0)
  })
})

describe('extractFacts - goal extraction', () => {
  it('sets goal from first user message with >=15 words', () => {
    const longTask = 'Please refactor the authentication module to use JWT tokens instead of session cookies for stateless operation.'
    const facts = extractFacts([userText(longTask)])
    expect(facts.goal).toBe(longTask)
  })

  it('does not set goal from short messages (<15 words)', () => {
    const facts = extractFacts([userText('Hello, fix the bug.')])
    expect(facts.goal).toBeUndefined()
  })

  it('does not overwrite goal once set (first substantial message wins)', () => {
    const firstTask = 'Build a REST API for the user management module with CRUD endpoints and JWT authentication.'
    const secondTask = 'Now refactor the tests to use the new mock library instead of the old one please thank you.'
    const facts = extractFacts([userText(firstTask), userText(secondTask)])
    expect(facts.goal).toBe(firstTask)
  })

  it('carries forward existing goal when accumulating', () => {
    const prev = extractFacts([userText('Implement a full-stack blog platform with Next.js React and PostgreSQL database with authentication.')])
    const next = extractFacts([userText('Also add search functionality to the blog platform so users can find posts easily.')], prev)
    expect(next.goal).toBe(prev.goal)
  })

  it('redacts secrets in the extracted goal', () => {
    // 20 words — above threshold; the sk-ant key embedded in it must be masked.
    const taskWithSecret = 'Connect to the production database cluster using the API key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA to initialise the admin service client.'
    const facts = extractFacts([userText(taskWithSecret)])
    expect(facts.goal).toBeDefined()
    expect(facts.goal).not.toContain('sk-ant-api03')
    expect(facts.goal).toContain('[REDACTED]')
  })
})

describe('extractFacts - accumulation', () => {
  it('accumulates into existing facts when prev is provided', () => {
    const prev = extractFacts([toolUse('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' })])
    const next = extractFacts([toolUse('Edit', { file_path: 'b.ts', old_string: 'p', new_string: 'q' })], prev)
    expect(next.files.length).toBe(2)
    expect(next.changes.length).toBe(2)
  })
})

describe('extractFacts - caps', () => {
  it('caps files at 50', () => {
    const events: TranscriptEvent[] = []
    for (let i = 0; i < 60; i++) {
      events.push(toolUse('Read', { file_path: `file${i}.ts` }))
    }
    const facts = extractFacts(events)
    expect(facts.files.length).toBe(50)
  })
})
