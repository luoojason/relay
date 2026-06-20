import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { parseEvents, readNewEvents } from '../src/transcript.js'

const FIXTURE = new URL('./fixtures/session.jsonl', import.meta.url).pathname

describe('parseEvents', () => {
  it('returns an array for valid jsonl', () => {
    const jsonl = [
      JSON.stringify({ type: 'user', message: { content: 'hello' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y' } }] } }),
    ].join('\n')
    const events = parseEvents(jsonl)
    expect(events.length).toBeGreaterThan(0)
  })

  it('skips blank lines without throwing', () => {
    const jsonl = '\n\n' + JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n'
    const events = parseEvents(jsonl)
    expect(events).toHaveLength(1)
  })

  it('skips garbled lines without throwing', () => {
    const jsonl = 'NOT JSON\n' + JSON.stringify({ type: 'user', message: { content: 'ok' } })
    const events = parseEvents(jsonl)
    expect(events).toHaveLength(1)
  })

  it('parses Edit tool_use with input.file_path', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Edit', input: { file_path: 'src/config.ts', old_string: 'const debug = false', new_string: 'const debug = true' } }
        ]
      }
    })
    const events = parseEvents(jsonl)
    const tu = events.find(e => e.kind === 'tool_use' && e.tool === 'Edit')
    expect(tu).toBeDefined()
    expect((tu!.input as Record<string, unknown>)['file_path']).toBe('src/config.ts')
  })

  it('parses Bash tool_use', () => {
    const jsonl = JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }
        ]
      }
    })
    const events = parseEvents(jsonl)
    const tu = events.find(e => e.kind === 'tool_use' && e.tool === 'Bash')
    expect(tu).toBeDefined()
    expect((tu!.input as Record<string, unknown>)['command']).toBe('npm test')
  })

  it('parses tool_result with isError true', () => {
    const jsonl = JSON.stringify({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', content: 'FAIL: 3 tests failed', is_error: true }
        ]
      }
    })
    const events = parseEvents(jsonl)
    const tr = events.find(e => e.kind === 'tool_result')
    expect(tr).toBeDefined()
    expect(tr!.isError).toBe(true)
  })

  it('parses tool_result with isError false', () => {
    const jsonl = JSON.stringify({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', content: 'ok', is_error: false }
        ]
      }
    })
    const events = parseEvents(jsonl)
    const tr = events.find(e => e.kind === 'tool_result')
    expect(tr).toBeDefined()
    expect(tr!.isError).toBe(false)
  })

  it('parses string content as text event', () => {
    const jsonl = JSON.stringify({ type: 'user', message: { content: 'plain text' } })
    const events = parseEvents(jsonl)
    expect(events[0]!.kind).toBe('user')
    expect(events[0]!.text).toBe('plain text')
  })

  it('parses fixture file and finds Edit and Bash tool_use events', () => {
    const { readFileSync } = require('fs') as typeof import('fs')
    const text = readFileSync(FIXTURE, 'utf8')
    const events = parseEvents(text)
    const editEvent = events.find(e => e.kind === 'tool_use' && e.tool === 'Edit')
    const bashEvent = events.find(e => e.kind === 'tool_use' && e.tool === 'Bash')
    expect(editEvent).toBeDefined()
    expect((editEvent!.input as Record<string, unknown>)['file_path']).toBe('src/config.ts')
    expect(bashEvent).toBeDefined()
    const errResult = events.filter(e => e.kind === 'tool_result' && e.isError === true)
    expect(errResult.length).toBeGreaterThan(0)
  })
})

describe('readNewEvents', () => {
  let tmpDir: string
  let filePath: string

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'relay-transcript-'))
    filePath = join(tmpDir, 'session.jsonl')
    const line1 = JSON.stringify({ type: 'user', message: { content: 'hello' } })
    const line2 = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y' } }] } })
    await writeFile(filePath, line1 + '\n' + line2 + '\n', 'utf8')
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('reads all events from offset 0', async () => {
    const { events, newOffset } = await readNewEvents(filePath, 0)
    expect(events.length).toBeGreaterThan(0)
    const { statSync } = require('fs') as typeof import('fs')
    const size = statSync(filePath).size
    expect(newOffset).toBe(size)
  })

  it('returns empty events when called again at newOffset', async () => {
    const first = await readNewEvents(filePath, 0)
    const second = await readNewEvents(filePath, first.newOffset)
    expect(second.events).toHaveLength(0)
    expect(second.newOffset).toBe(first.newOffset)
  })

  it('returns only events appended after a non-zero offset', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-incr-'))
    const fp = join(dir, 's.jsonl')
    const l1 = JSON.stringify({ type: 'user', message: { content: 'first' } })
    await writeFile(fp, l1 + '\n', 'utf8')
    const first = await readNewEvents(fp, 0)
    expect(first.events).toHaveLength(1)

    const { appendFile } = await import('node:fs/promises')
    const l2 = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo second' } }] } })
    await appendFile(fp, l2 + '\n', 'utf8')

    const second = await readNewEvents(fp, first.newOffset)
    expect(second.events).toHaveLength(1)
    const tu = second.events.find(e => e.kind === 'tool_use')
    expect(tu).toBeDefined()
    expect((tu!.input as Record<string, unknown>)['command']).toBe('echo second')

    await rm(dir, { recursive: true, force: true })
  })

  it('keeps byte offsets correct across multibyte characters', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'relay-mb-'))
    const fp = join(dir, 's.jsonl')
    // 3-byte UTF-8 characters built without typed escapes.
    const wide = String.fromCharCode(0x4e16) + String.fromCharCode(0x754c)
    const l1 = JSON.stringify({ type: 'user', message: { content: 'hello ' + wide } })
    await writeFile(fp, l1 + '\n', 'utf8')
    const first = await readNewEvents(fp, 0)
    const { statSync } = require('fs') as typeof import('fs')
    expect(first.newOffset).toBe(statSync(fp).size)

    const { appendFile } = await import('node:fs/promises')
    const l2 = JSON.stringify({ type: 'user', message: { content: wide + ' world' } })
    await appendFile(fp, l2 + '\n', 'utf8')

    const second = await readNewEvents(fp, first.newOffset)
    expect(second.events).toHaveLength(1)
    expect(second.events[0]!.text).toContain(wide)

    await rm(dir, { recursive: true, force: true })
  })
})
