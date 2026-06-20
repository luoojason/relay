import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { relayPaths, readJson, writeJson, readText, writeText, ensureRelayDir } from '../src/state.js'
import type { Facts } from '../src/types.js'

let tmpDir: string

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'relay-test-'))
})

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

describe('relayPaths', () => {
  it('dir ends with .relay', () => {
    const paths = relayPaths(tmpDir)
    expect(paths.dir).toBe(join(tmpDir, '.relay'))
  })

  it('returns expected file paths inside .relay', () => {
    const paths = relayPaths(tmpDir)
    expect(paths.facts).toBe(join(tmpDir, '.relay', 'facts.json'))
    expect(paths.journal).toBe(join(tmpDir, '.relay', 'journal.md'))
    expect(paths.brief).toBe(join(tmpDir, '.relay', 'brief.md'))
    expect(paths.state).toBe(join(tmpDir, '.relay', 'state.json'))
  })
})

describe('readJson / writeJson', () => {
  it('round-trips a Facts object', async () => {
    const facts: Facts = {
      files: [{ path: 'src/foo.ts', ops: ['Edit'], order: 0 }],
      changes: [{ file: 'src/foo.ts', anchor: 'old', change: 'new' }],
      commands: [{ cmd: 'npm test', kind: 'test', failed: false }],
      errors: [],
      todos: [{ content: 'finish it', status: 'pending' }],
      branch: 'main',
      cwd: '/tmp/proj',
      constraints: ['always use tabs'],
      turnCount: 3,
    }
    const targetPath = join(tmpDir, 'facts.json')
    await writeJson(targetPath, facts)
    const result = await readJson<Facts>(targetPath)
    expect(result).toEqual(facts)
  })

  it('returns null for a missing file', async () => {
    const result = await readJson(join(tmpDir, 'no-such-file.json'))
    expect(result).toBeNull()
  })

  it('returns null for a file with invalid JSON', async () => {
    const badPath = join(tmpDir, 'bad.json')
    await writeText(badPath, 'not json at all {{')
    const result = await readJson(badPath)
    expect(result).toBeNull()
  })

  it('creates parent directories automatically', async () => {
    const nested = join(tmpDir, 'a', 'b', 'c', 'data.json')
    await writeJson(nested, { x: 1 })
    const result = await readJson<{ x: number }>(nested)
    expect(result?.x).toBe(1)
  })
})

describe('readText / writeText', () => {
  it('returns empty string for a missing file', async () => {
    const result = await readText(join(tmpDir, 'no-such-file.md'))
    expect(result).toBe('')
  })

  it('round-trips text content', async () => {
    const p = join(tmpDir, 'note.md')
    await writeText(p, 'hello relay')
    const result = await readText(p)
    expect(result).toBe('hello relay')
  })

  it('creates parent directories automatically', async () => {
    const nested = join(tmpDir, 'x', 'y', 'note.md')
    await writeText(nested, 'deep text')
    const result = await readText(nested)
    expect(result).toBe('deep text')
  })
})

describe('ensureRelayDir', () => {
  it('creates the .relay directory if absent', async () => {
    const paths = relayPaths(tmpDir)
    await ensureRelayDir(tmpDir)
    const { stat } = await import('node:fs/promises')
    const s = await stat(paths.dir)
    expect(s.isDirectory()).toBe(true)
  })

  it('is idempotent when .relay already exists', async () => {
    await ensureRelayDir(tmpDir)
    await expect(ensureRelayDir(tmpDir)).resolves.toBeUndefined()
  })

  it('writes a .relay/.gitignore containing *', async () => {
    await ensureRelayDir(tmpDir)
    const result = await readText(join(tmpDir, '.relay', '.gitignore'))
    expect(result.trim()).toBe('*')
  })
})
