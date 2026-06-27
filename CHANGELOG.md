# Changelog

All notable changes to relay are documented here.

## [Unreleased] — relay/dig branch

### Security

- **redact: three confirmed bypass bugs fixed**
  - Stripe keys (`sk_live_*`, `sk_test_*`) used underscore separators; the existing `sk-` pattern required a hyphen and never matched them. New explicit Stripe pattern added.
  - NAME=VALUE multi-word passwords (e.g. `DB_PASSWORD=my secret phrase`) were only partially masked — `\S+` stopped at the first whitespace, leaving the remainder in plain text. Changed to capture quoted values or the full rest-of-line.
  - URL passwords containing embedded `@` (e.g. `pg://user:p@ss@host`) were truncated at the first `@`; changed `[^@\s]+` to greedy `.+` so the regex engine backtracks to the last `@` before the host.

- **redact: eight new secret patterns added**
  - Fine-grained GitHub PATs (`github_pat_[A-Za-z0-9_]{20,}`)
  - All GitHub token variants: `gho_`, `ghu_`, `ghs_`, `ghr_` (previously only `ghp_` was tested)
  - Slack tokens (`xox[bpas]-*`)
  - Google API keys (`AIza[35 chars]`)
  - JWTs (three-segment `eyJ<header>.<payload>.<signature>`)
  - PEM private-key blocks (`-----BEGIN * PRIVATE KEY-----` … `-----END`; body redacted, markers preserved)
  - Anthropic `sk-ant-api03-*` keys (covered by existing `sk-` rule; explicit regression test added)
  - MongoDB/MySQL connection strings with embedded credentials (covered by fixed URL rule)

- **hooks: journal content is now redacted before writing brief.md**
  The journal (`.relay/journal.md`) is written directly by the model so credentials can appear there. `refresh()` now applies `redactSecrets` to the raw journal on every read path before assembling `brief.md` or injecting context at `SessionStart`.

- **test coverage**: 44 redact unit tests (up from 9); 3 adapter integration tests verify that secrets do not appear in the on-disk `facts.json` or `brief.md` artifacts.

### Fixed

- **assemble: protected sections (Decisions, Gotchas, Commands) could starve each other under a tight budget.** Non-protected sections correctly reserved tokens for later protected sections, but a protected section itself (e.g., a large Decisions block) admitted with no such reserve could exhaust the budget before Gotchas or Commands were reached. The reserve computation is now applied uniformly to every section.

### Added

- **extract: `Facts.goal` field** — the first user message with >=15 words is captured as the session goal, redacted, and capped at 300 characters. `assembleBrief` prefers `facts.goal` over the previously dead `lastSummary` path, so the `## Goal` section now shows a real task statement on first run instead of `_not yet defined_`.

### Tests

| Suite | Before | After |
|---|---|---|
| redact.test.ts | 9 | 44 |
| extract.test.ts | 32 | 37 |
| assemble.test.ts | 14 | 18 |
| adapters.test.ts | 19 | 22 |
| **Total** | **135** | **182** |
