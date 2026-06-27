# Changelog

All notable changes to relay are documented here.

## [Unreleased] — relay/dig branch (continued)

### Fixed — precision fixes (3 bugs)

- **CONSTRAINT-FROM-GOAL FALSE POSITIVE** (`src/extract.ts`): Constraint extraction
  was firing on the same user message that established the session goal, producing
  spurious constraints from task-statement phrasing such as "make sure all CI checks
  pass". Fix: the message that sets `facts.goal` (first message with >=15 words) is
  now skipped for constraint extraction entirely. Standalone constraint messages
  (`Always use TypeScript`, `Never use @ts-ignore`) that arrive after the goal is set
  are unaffected. Tests: goal message with "make sure" produces zero constraints;
  standalone constraints after goal are still captured (two regression guards).

- **SHOW TEXT-RENDERER ERROR DETAIL** (`src/show.ts`): `renderText()` rendered failed
  commands as `cmd [kind] FAILED` without the captured error text, while JSON mode and
  the assembled brief both included it. Fix: when a failed command has an `error` field,
  the text renderer now appends `FAILED: <first line, capped at 120 chars>`. Commands
  without error text still show plain `FAILED`. `ShowResult.recentCommands` type updated
  to expose `error?: string`. Test: error detail (e.g. `TS2304`) appears in text render.

- **NEXTSTEP THRESHOLD GUARD** (`src/extract.ts`): `nextStep` was updating on any user
  message with >=10 words, which could capture chatter. Fix: threshold lowered to 6
  words AND the message must match `NEXT_STEP_DIRECTIVE_PATTERN` — it must start with
  (optional `now`/`please` prefix +) a recognised action verb. This lets short imperatives
  like "Now add a refresh-token expiry check to validate()" (8 words) qualify while
  filtering acknowledgements. Tests: 4-word ack "ok thanks, looks good" is never captured;
  8-word directive "Now add a refresh-token expiry check to validate()" is captured.

### Tests

| Suite | Before | After |
|---|---|---|
| extract.test.ts | 39 | 42 |
| extract-quality.test.ts | 40 | 42 |
| show.test.ts | 27 | 28 |
| **Total** | **263** | **269** |

---

### Changed — extraction quality pass (5 improvements)

- **FAILED COMMANDS WITH ERRORS** (`src/extract.ts`, `src/types.ts`, `src/assemble.ts`):
  When a Bash command fails, relay now captures the error output from the correlated
  `tool_result` and attaches it to the `CommandRecord` as `error?: string`. The brief
  renders failed commands as `` `cmd` [kind] FAILED: <error snippet> `` instead of a bare
  `FAILED` marker. ID-based correlation is used first (correct for parallel commands);
  adjacency fallback handles older transcripts without block IDs. Error text is truncated
  to 200 chars and redacted before storage. Tests: id correlation, adjacency fallback,
  parallel mis-attribution prevention, success leaves error absent, error shows in brief.

- **USER CONSTRAINTS / PREFERENCES** (`src/extract.ts`):
  Extended the constraint-detection regex from 6 to 12 keywords:
  `always | never | don't (ASCII + Unicode U+2019) | do not | prefer | must | avoid |
  ensure | make sure | should not | shall not | require`. Added case-insensitive
  deduplication: a constraint already present in `facts.constraints` (same text, case-fold)
  is not added again, so repeated user reminders do not inflate the list. Tests: each new
  keyword, Unicode smart-apostrophe, dedup within a single pass, dedup across
  accumulation, two distinct constraints with the same keyword both captured, two
  negative fixtures (plain descriptive text; generic instruction without any keyword).

- **GOAL / NEXT-STEP** (`src/extract.ts`, `src/types.ts`, `src/assemble.ts`):
  Added `nextStep?: string` to `Facts`. It captures the most recent user message with
  ≥10 words and is updated on every new qualifying message (unlike `goal`, which is
  frozen at first set). In `assembleBrief`, when `nextStep` differs from `goal`, it is
  rendered as `**Latest directive:** <text>` inside the Goal section so the next session
  sees both the original task and the current working intent. When `goal` was never set
  (session started with short messages), `nextStep` fills the Goal slot. Tests: initial
  set, update on later message, goal stays frozen, carry-forward in prev accumulation,
  nextStep updated across accumulation, brief annotation shown/hidden, fallback to
  nextStep when goal absent.

- **FILE + CHANGE FIDELITY** (`src/assemble.ts`):
  Added `deduplicateChangesByFile(changes)` (exported). The brief's "Recent changes"
  section runs changes through this function before the per-section cap, so when a file
  is edited many times only its most recent change is shown. Last-occurrence order is
  preserved (each file appears at its most-recent edit position). Tests: single-file
  multiple edits keeps only latest, distinct files preserved, correct recency ordering,
  three edits reduces to one in brief, over-dedup prevented.

- **ROBUSTNESS** (`src/transcript.ts`, `src/extract.ts`):
  - `thinking` blocks (`type: 'thinking'`) are now skipped in `parseRecord`; they no
    longer emit empty assistant events or inflate `turnCount`.
  - `tool_result` content that is an array of typed blocks (as returned by some Claude
    API paths) is text-extracted (joining `text`-typed blocks) rather than JSON-serialised.
  - `tool_result` events with an undefined or empty `result` field no longer push empty
    strings into `facts.errors`; only non-empty error text is recorded.
  - Unknown block types fall through without crashing.
  Tests: thinking skipped (no empty events), `turnCount` not inflated by thinking, array
  content extracted, `isError` preserved with array content, missing input fields no
  crash, undefined result no crash, unknown block type no crash, parallel tool_use blocks
  all parsed.

### Tests

| Suite | Before | After |
|---|---|---|
| extract-quality.test.ts | 0 | 40 |
| **Total** | **223** | **263** |

---

### Fixed — bench harness validity + robustness (4 bugs)

- **FAIRNESS — bench/arms.ts: relay arm now derives journal from transcript**
  The relay arm was constructed with `journal=''` and `lastSummary=''`, leaving the
  `## Decisions` section permanently blank. In production, `hooks.ts` calls
  `assembleBrief(facts, journal, lastSummary)` where `journal` comes from
  `.relay/journal.md` (written by the model during the session). The benchmark now
  replicates this: `buildArmContext('relay', ...)` calls `model(JOURNAL_PROMPT + transcript)`
  to derive decisions from the transcript the same way a live session would populate the
  journal, then passes that to `assembleBrief`. The new exported `JOURNAL_PROMPT` constant
  lets tests match on the exact prefix. Tests: relay arm calls model for journal, journal
  content appears in Decisions, empty journal still works, discriminating fact survives.

- **ROBUSTNESS — bench/run.ts: transient detection moved off stdout content**
  The previous `close` handler rejected with retry if `stdout` contained
  `API Error`, `rate limit`, etc. — even for code-0 responses where the model was
  legitimately discussing error-handling code. The fix: `code === 0` always resolves;
  only non-zero exit codes reject and trigger retries. Stdout content is never consulted.
  Tests: exit-0 response containing "rate limit" resolves in one spawn call; exit-1
  retries exactly 5 times and returns ''.

- **ROBUSTNESS — bench/run.ts: large prompts now passed via stdin**
  The ceiling arm renders the full raw transcript into the prompt, which can exceed
  macOS `ARG_MAX` (~1 MB) when passed as `-p <prompt>`. The spawn now uses
  `['-p', '-']` (stdin indicator) with `stdio: ['pipe', 'pipe', 'pipe']`; the prompt is
  written to `child.stdin` and the stream is closed. No prompt text ever appears in argv.
  Tests: argv does not contain the prompt; a 1 MB prompt is captured from stdin; the
  exact prompt string arrives via stdin writes.

- **CORRECTNESS — bench/run.ts: semaphore state is now per-makeClaudeModel instance**
  `active` (number) and `waiters` (array) were module-level, shared across all
  `runBench` calls in a process. A second call could see leftover semaphore state from
  the first, causing cross-blocking or incorrect accounting. All concurrency state is
  now enclosed inside `makeClaudeModel()`, which is called fresh per `runBench` non-dry
  run. The `sleepFn` and `timeoutMs` parameters are also injectable for tests.
  Tests: model A occupying its only slot does not block an independent model B;
  two sequential and two concurrent `runBench` dry-run calls all complete correctly.

### Tests

| Suite | Before | After |
|---|---|---|
| bench-bugs.test.ts | 0 | 13 |
| **Total** | **210** | **223** |

### Added

- **`relay show` / `relay doctor` CLI subcommand** — offline inspector of the current `.relay/` state. Reads `facts.json`, `journal.md`, and `brief.md` and prints a structured summary: goal, files touched with op/change counts, journal entries, constraints, recent errors, recent commands, and brief size (chars/tokens). Supports `--format text|json` and an optional positional path argument (defaults to cwd). Returns a clear no-state message on missing `.relay/` and exits 0. Reuses all existing extract/assemble/state/journal readers with no duplication. Wired into `cli.ts` via the existing dispatch pattern; `relay doctor` is an alias. 27 new tests cover text format, JSON format, empty-dir handling, field correctness, and dispatch integration.

### Fixed

- **journal.ts: TOCTOU race (data-loss bug) fixed with atomic appends** — `appendJournal` previously used a read-modify-write: it read the whole journal, checked the last line, then overwrote the file. Two concurrent hook processes (Stop firing while PreCompact is mid-write, or two rapid Stop events) would both read the same state and the second write would silently overwrite the first, dropping an entry. Fixed by replacing `writeText(journal, existing + line)` with `appendFile(journal, line, 'utf8')`, which uses `O_APPEND` and is atomic at the OS level. Consecutive-line dedup is preserved as a best-effort read before the append; the vanishingly rare race where two identical concurrent entries both pass the dedup check is far less harmful than losing a distinct entry. One new regression test (`concurrent appends do not lose entries`) confirms all three concurrent entries survive.

### Removed

- **`Facts.branch` and `Facts.cwd` dead fields** — these optional fields were declared in `types.ts` and forwarded through `extractFacts` but were never populated from real values (no git-branch detection, no cwd injection) and were never consumed by `assembleBrief`. Removed from the type and from the prev-facts copy in `extractFacts` to prevent future confusion.

### Cleanup

- **ESM `require('fs')` calls removed from `test/transcript.test.ts`** — lines that used `require('fs') as typeof import('fs')` to get `readFileSync` and `statSync` are now a top-level `import { readFileSync, statSync } from 'node:fs'`, consistent with the rest of the test suite and the project's `"type": "module"` setting.
- **`dist/` added to `.gitignore`, `dist/cli.js` untracked** — the compiled artifact was committed and kept showing dirty after every build. Added `dist/` to `.gitignore` and ran `git rm --cached dist/cli.js` to stop tracking it without deleting the file. Source files in `src/` are unaffected.

### Tests

| Suite | Before | After |
|---|---|---|
| show.test.ts | 0 | 27 |
| journal.test.ts | 6 | 7 |
| **Total** | **182** | **210** |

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
