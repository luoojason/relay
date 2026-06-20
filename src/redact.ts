const MASK = '[REDACTED]'

// Each entry replaces a recognised secret with [REDACTED]. Order matters:
// connection-string and NAME=VALUE assignments run first so a structured
// secret is masked as a unit before the narrower token shapes are tried.
export function redactSecrets(s: string): string {
  if (!s) return s
  let out = s

  // Connection-string passwords: scheme://user:PASSWORD@host
  out = out.replace(/(:\/\/[^:\s/@]+:)([^@\s]+)(@)/g, `$1${MASK}$3`)

  // NAME=VALUE / NAME: VALUE where NAME names a secret
  out = out.replace(
    /(\b[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*[:=]\s*)(\S+)/gi,
    `$1${MASK}`
  )

  // Authorization: Bearer <token>
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, `$1${MASK}`)

  // AWS access key ids
  out = out.replace(/AKIA[0-9A-Z]{12,}/g, MASK)

  // OpenAI / Anthropic-style sk- keys
  out = out.replace(/sk-[A-Za-z0-9_-]{16,}/g, MASK)

  // GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_)
  out = out.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, MASK)

  return out
}
