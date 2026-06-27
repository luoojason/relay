import { describe, it, expect } from 'vitest'
import { redactSecrets } from '../src/redact.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function masked(s: string): boolean {
  return s.includes('[REDACTED]')
}

// ---------------------------------------------------------------------------
// Original patterns (regression suite — must stay green)
// ---------------------------------------------------------------------------

describe('redactSecrets — original patterns', () => {
  it('masks Authorization Bearer tokens', () => {
    const out = redactSecrets('Authorization: Bearer abcDEF123ghiJKL456mno')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('abcDEF123ghiJKL456mno')
  })

  it('masks AWS access key ids', () => {
    const out = redactSecrets('key is AKIAIOSFODNN7EXAMPLE here')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE')
  })

  it('masks sk- style keys', () => {
    const out = redactSecrets('use sk-abcdefghij1234567890 now')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('sk-abcdefghij1234567890')
  })

  it('masks GitHub ghp_ tokens', () => {
    const token = 'ghp_' + 'A'.repeat(36)
    const out = redactSecrets('token ' + token)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })

  it('masks NAME=VALUE secret assignments', () => {
    const out = redactSecrets('export MY_API_KEY=supersecretvalue123')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('supersecretvalue123')
  })

  it('masks PASSWORD assignments', () => {
    const out = redactSecrets('DB_PASSWORD=hunter2pw')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('hunter2pw')
  })

  it('masks connection-string passwords', () => {
    const out = redactSecrets('postgres://admin:hunter2pw@db.example.com:5432/app')
    expect(masked(out)).toBe(true)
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

// ---------------------------------------------------------------------------
// Bug fixes — three confirmed broken cases (AUDIT findings)
// ---------------------------------------------------------------------------

describe('redactSecrets — bug fixes', () => {
  // BUG 1: Stripe sk_live_/sk_test_ used underscore separator, not hyphen;
  //         the old /sk-.../ never matched them.
  it('masks Stripe sk_live_ secret keys', () => {
    const key = 'sk_live_abcdefghij1234567890xxxx'
    const out = redactSecrets(`STRIPE_SECRET=${key}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(key)
  })

  it('masks Stripe sk_test_ secret keys', () => {
    const key = 'sk_test_abcdefghij1234567890xxxx'
    const out = redactSecrets(`key=${key}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(key)
  })

  it('masks Stripe pk_live_ publishable keys', () => {
    const key = 'pk_live_abcdefghij1234567890xxxx'
    const out = redactSecrets(`STRIPE_PK=${key}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(key)
  })

  it('leaves bare identifier sk_testify untouched (precision: short suffix)', () => {
    // 'sk_testify' has only 7 chars after sk_test_ — below the 24-char minimum.
    const out = redactSecrets('import sk_testify from "testify"')
    expect(out).toBe('import sk_testify from "testify"')
  })

  // BUG 2: Multi-word password partial masking — old \S+ stopped at whitespace.
  it('masks full multi-word password value (not just first token)', () => {
    const out = redactSecrets('DB_PASSWORD=my secret phrase')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('my secret phrase')
    expect(out).not.toContain('secret phrase')
    expect(out).not.toContain('phrase')
  })

  it('masks quoted multi-word secret values', () => {
    const out = redactSecrets('API_KEY="my secret key phrase"')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('my secret key phrase')
  })

  it('masks single-word secret values (regression: \\ S+ fix must not break)', () => {
    const out = redactSecrets('MY_TOKEN=abc123xyz')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('abc123xyz')
  })

  // BUG 3: URL password containing '@' — old [^@\s]+ stopped at first '@'.
  it('masks full password containing embedded @ in connection string', () => {
    const out = redactSecrets('pg://user:p@ss@host/db')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('p@ss')
    // Host is preserved.
    expect(out).toContain('@host')
  })

  it('still masks a plain connection-string password (regression)', () => {
    const out = redactSecrets('mysql://root:hunter2@db.example.com:3306/app')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('hunter2')
    expect(out).toContain('@db.example.com')
  })

  it('masks mongodb+srv URI with embedded credentials', () => {
    const out = redactSecrets('mongodb+srv://alice:s3cr3t@cluster.mongodb.net/mydb')
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('s3cr3t')
    expect(out).toContain('@cluster.mongodb.net')
  })
})

// ---------------------------------------------------------------------------
// New patterns
// ---------------------------------------------------------------------------

describe('redactSecrets — GitHub token variants', () => {
  for (const prefix of ['ghp', 'gho', 'ghu', 'ghs', 'ghr'] as const) {
    const token = `${prefix}_${'B'.repeat(36)}`
    it(`masks ${prefix}_ token`, () => {
      const out = redactSecrets(`git token ${token} here`)
      expect(masked(out)).toBe(true)
      expect(out).not.toContain(token)
    })
  }
})

describe('redactSecrets — fine-grained GitHub PAT', () => {
  it('masks github_pat_ fine-grained personal access token', () => {
    const token = 'github_pat_' + 'A'.repeat(40)
    const out = redactSecrets(`token=${token}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })

  it('leaves github_path_something untouched (precision: wrong suffix)', () => {
    // 'github_path_' is not a PAT prefix.
    const s = 'const github_path_util = require("path")'
    expect(redactSecrets(s)).toBe(s)
  })
})

describe('redactSecrets — Slack tokens', () => {
  it('masks xoxb- bot token', () => {
    const token = 'xoxb-12345-67890-abcdefghij1234567890abcdef'
    const out = redactSecrets(`slack_token=${token}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })

  it('masks xoxp- user token', () => {
    const token = 'xoxp-12345-67890-abcdefghij1234567890abcdef'
    const out = redactSecrets(token)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })

  it('masks xoxa- app token', () => {
    const token = 'xoxa-12345-67890-abcdefghij'
    const out = redactSecrets(token)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })

  it('masks xoxs- socket mode token', () => {
    const token = 'xoxs-12345-67890-abcdefghij'
    const out = redactSecrets(token)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(token)
  })
})

describe('redactSecrets — Google API keys', () => {
  it('masks AIzaSy... Google API key', () => {
    const key = 'AIza' + 'S'.repeat(35)
    const out = redactSecrets(`GOOGLE_API_KEY=${key}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(key)
  })

  it('leaves short AIza prefix untouched (precision: only 4 chars, below 35-char suffix)', () => {
    // AIzaShort has < 35 chars after AIza.
    const out = redactSecrets('const AIzaShort = true')
    expect(out).toBe('const AIzaShort = true')
  })
})

describe('redactSecrets — JWTs', () => {
  // Real JWT structure: eyJ<header>.<eyJ payload>.<signature>  (all base64url)
  const header = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ'   // 36 chars after eyJ → fine
  const payload = 'eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI'  // 36 chars
  const sig = 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'

  it('masks a valid three-part JWT', () => {
    const jwt = `${header}.${payload}.${sig}`
    const out = redactSecrets(`Authorization: Bearer ${jwt}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(sig)
  })

  it('leaves a string with only two JWT segments untouched (precision)', () => {
    // Two-segment "JWT" is not a real JWT (missing signature).
    const partial = `${header}.${payload}`
    const out = redactSecrets(`token=${partial}`)
    // The NAME=VALUE rule redacts this because TOKEN is a keyword.
    // That is intentional and correct — test that the raw partial alone is safe.
    const raw = redactSecrets(partial)
    // A two-segment JWT-looking string without surrounding secret context
    // should NOT match the three-segment JWT pattern.
    expect(raw).not.toContain('[REDACTED]')
  })

  it('leaves "eyJhello" (short, no dots) untouched (precision)', () => {
    const out = redactSecrets('const eyJhello = 1')
    expect(out).toBe('const eyJhello = 1')
  })
})

describe('redactSecrets — PEM private key blocks', () => {
  const pemRsa = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA4f5wg5l2hKsTeNem/V41fGnJm6gOdrj8ym3rFkEU/wT8RDtnSgFEZOQpHEgQ',
    'aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdef==',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n')

  const pemEc = [
    '-----BEGIN EC PRIVATE KEY-----',
    'MHQCAQEEIOaKBZ4JXRJiaqkjHWYAAAAAAAAAAAAABKAoGCCqGSM49AwEHoWQDYg==',
    '-----END EC PRIVATE KEY-----',
  ].join('\n')

  it('masks RSA private key body', () => {
    const out = redactSecrets(pemRsa)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('MIIEowIBAAKCAQEA')
    // Markers themselves are preserved for context.
    expect(out).toContain('-----BEGIN RSA PRIVATE KEY-----')
    expect(out).toContain('-----END RSA PRIVATE KEY-----')
  })

  it('masks EC private key body', () => {
    const out = redactSecrets(pemEc)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain('MHQCAQEEIOaKBZ4JXRJiaqkjHWYA')
  })

  it('leaves BEGIN PUBLIC KEY untouched (precision: public key is not a secret)', () => {
    const pub = [
      '-----BEGIN PUBLIC KEY-----',
      'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA2a...',
      '-----END PUBLIC KEY-----',
    ].join('\n')
    const out = redactSecrets(pub)
    expect(out).toBe(pub)
  })
})

describe('redactSecrets — Anthropic sk-ant- keys', () => {
  it('masks sk-ant-api03 style Anthropic keys', () => {
    // Caught by the generic sk-[A-Za-z0-9_-]{16,} rule.
    const key = 'sk-ant-api03-abcdefghij1234567890-AAAA'
    const out = redactSecrets(`ANTHROPIC_API_KEY=${key}`)
    expect(masked(out)).toBe(true)
    expect(out).not.toContain(key)
  })
})

// ---------------------------------------------------------------------------
// Benign-negative precision tests
// ---------------------------------------------------------------------------

describe('redactSecrets — benign-negative precision', () => {
  it('leaves a normal variable named "key" untouched', () => {
    expect(redactSecrets('const key = "hello"')).toBe('const key = "hello"')
  })

  it('leaves a public URL untouched', () => {
    const url = 'https://api.example.com/v1/users?page=1'
    expect(redactSecrets(url)).toBe(url)
  })

  it('leaves a base64 image data URI untouched', () => {
    const dataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    expect(redactSecrets(dataUri)).toBe(dataUri)
  })

  it('leaves ordinary prose untouched', () => {
    const s = 'The function returns a promise that resolves to a string.'
    expect(redactSecrets(s)).toBe(s)
  })

  it('leaves a URL with no credentials untouched', () => {
    const s = 'postgres://db.example.com:5432/app'
    // No user:pass@ → no connection-string match.
    expect(redactSecrets(s)).toBe(s)
  })
})
