import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { appendJournal, readJournal } from '../src/journal.js'

let tmpDir: string

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'relay-journal-'))
})

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

describe('readJournal', () => {
  it('returns empty string when journal does not exist', async () => {
    const result = await readJournal(tmpDir)
    expect(result).toBe('')
  })
})

describe('appendJournal', () => {
  it('appends two distinct lines and both appear in readJournal', async () => {
    await appendJournal(tmpDir, 'first entry')
    await appendJournal(tmpDir, 'second entry')
    const text = await readJournal(tmpDir)
    expect(text).toContain('first entry')
    expect(text).toContain('second entry')
  })

  it('formats lines as markdown list items', async () => {
    await appendJournal(tmpDir, 'something happened')
    const text = await readJournal(tmpDir)
    expect(text).toMatch(/^- something happened/m)
  })

  it('deduplicates consecutive identical lines', async () => {
    await appendJournal(tmpDir, 'duplicate line')
    await appendJournal(tmpDir, 'duplicate line')
    const text = await readJournal(tmpDir)
    const count = (text.match(/duplicate line/g) ?? []).length
    expect(count).toBe(1)
  })

  it('does not deduplicate non-consecutive identical lines', async () => {
    await appendJournal(tmpDir, 'line a')
    await appendJournal(tmpDir, 'line b')
    await appendJournal(tmpDir, 'line a')
    const text = await readJournal(tmpDir)
    const count = (text.match(/line a/g) ?? []).length
    expect(count).toBe(2)
  })

  it('creates the .relay directory if absent', async () => {
    await appendJournal(tmpDir, 'auto-create dir test')
    const text = await readJournal(tmpDir)
    expect(text).toContain('auto-create dir test')
  })

  it('concurrent appends do not lose entries (TOCTOU regression)', async () => {
    // With the old read-modify-write pattern, concurrent appends would race:
    // all callers read the same empty state, and the last write wins, silently
    // dropping the others. appendFile (O_APPEND) makes each write atomic.
    await Promise.all([
      appendJournal(tmpDir, 'concurrent A'),
      appendJournal(tmpDir, 'concurrent B'),
      appendJournal(tmpDir, 'concurrent C'),
    ])
    const text = await readJournal(tmpDir)
    expect(text).toContain('concurrent A')
    expect(text).toContain('concurrent B')
    expect(text).toContain('concurrent C')
  })
})
