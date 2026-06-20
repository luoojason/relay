import { describe, it, expect } from 'vitest'
import { redactSecrets } from '../src/redact.js'

describe('redactSecrets', () => {
  it('masks Authorization Bearer tokens', () => {
    const out = redactSecrets('Authorization: Bearer abcDEF123ghiJKL456mno')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('abcDEF123ghiJKL456mno')
  })

  it('masks AWS access key ids', () => {
    const out = redactSecrets('key is AKIAIOSFODNN7EXAMPLE here')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })

  it('masks sk- style keys', () => {
    const out = redactSecrets('use sk-abcdefghij1234567890 now')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('sk-abcdefghij1234567890')
  })

  it('masks GitHub tokens', () => {
    const token = 'ghp_' + 'A'.repeat(36)
    const out = redactSecrets('token ' + token)
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain(token)
  })

  it('masks NAME=VALUE secret assignments', () => {
    const out = redactSecrets('export MY_API_KEY=supersecretvalue123')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('supersecretvalue123')
  })

  it('masks PASSWORD assignments', () => {
    const out = redactSecrets('DB_PASSWORD=hunter2pw')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('hunter2pw')
  })

  it('masks connection-string passwords', () => {
    const out = redactSecrets('postgres://admin:hunter2pw@db.example.com:5432/app')
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain('hunter2pw')
    expect(out).toContain('db.example.com')
  })

  it('leaves ordinary text untouched', () => {
    expect(redactSecrets('const a = 1')).toBe('const a = 1')
    expect(redactSecrets('i < rows.length')).toBe('i < rows.length')
  })

  it('returns empty string unchanged', () => {
    expect(redactSecrets('')).toBe('')
  })
})
