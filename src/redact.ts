const MASK = '[REDACTED]'

// Each entry replaces a recognised secret with [REDACTED]. Order matters:
// connection-string and NAME=VALUE assignments run first so a structured
// secret is masked as a unit before the narrower token shapes are tried.
export function redactSecrets(s: string): string {
  if (!s) return s
  let out = s

  // PEM private-key blocks (multi-line) — mask body between the markers.
  // Must run before NAME=VALUE so the key bytes never reach the next pass.
  out = out.replace(
    /(-----BEGIN[^-]*PRIVATE KEY-----)([\s\S]*?)(-----END[^-]*PRIVATE KEY-----)/g,
    `$1${MASK}$3`
  )

  // Connection-string passwords: scheme://user:PASSWORD@host
  // Greedy .+ (not [^@\s]+) allows passwords that themselves contain '@'.
  // The regex engine backtracks to the LAST '@' in the line, so only the
  // host portion — not part of the password — survives unmasked.
  out = out.replace(/(:\/{2}[^:\s/@]+:)(.+)(@)/g, `$1${MASK}$3`)

  // NAME=VALUE / NAME: VALUE where NAME names a secret.
  // Value is captured as a quoted string OR to end of line (not just \S+),
  // so multi-word values like 'DB_PASSWORD=my secret phrase' are fully masked.
  out = out.replace(
    /(\b[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\n]+)/gi,
    `$1${MASK}`
  )

  // Authorization: Bearer <token>
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, `$1${MASK}`)

  // AWS access key ids
  out = out.replace(/AKIA[0-9A-Z]{12,}/g, MASK)

  // Stripe publishable/secret keys — underscore separator, not hyphen.
  // Must come before the generic sk- rule so 'sk_live_...' is caught here.
  out = out.replace(/(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{24,}/g, MASK)

  // OpenAI / Anthropic-style sk- keys (hyphen separator)
  out = out.replace(/sk-[A-Za-z0-9_-]{16,}/g, MASK)

  // Fine-grained GitHub PATs (github_pat_ prefix, distinct from gh[pousr]_)
  out = out.replace(/github_pat_[A-Za-z0-9_]{20,}/g, MASK)

  // Classic GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_)
  out = out.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, MASK)

  // Slack tokens (bot, user, app, socket-mode)
  out = out.replace(/xox[bpas]-[0-9A-Za-z-]+/g, MASK)

  // Google API keys (AIzaSy... prefix)
  out = out.replace(/AIza[0-9A-Za-z_-]{35}/g, MASK)

  // JWTs: three base64url segments separated by dots
  out = out.replace(
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    MASK
  )

  return out
}
