# relay

Every time you run `/compact` or `/clear` in Claude Code, the agent gets dumber. It forgets the exact files it was editing, the precise changes it made, the commands that failed, and the hard constraints you told it to follow. The built-in compaction prose-summarizes everything, and facts get mangled or dropped entirely.

relay keeps it smart.

## What it does

relay re-injects a high-fidelity handoff brief on `/clear`, `/compact`, and session resume. Facts are kept verbatim -- file paths, exact before/after changes, command output, errors, and your stated constraints. Only the "why" (rationale, architecture decisions) is synthesized from your journal. Built-in `/compact` loses quality because it prose-summarizes facts; relay does not.

## Inspect state offline: `relay show` / `relay doctor`

The `relay show` (aliased as `relay doctor`) subcommand lets you inspect what relay has captured without starting a live Claude Code session.

```
# Text summary (default)
node dist/cli.js show

# JSON output
node dist/cli.js show --format json

# Inspect a different project directory
node dist/cli.js show /path/to/project
node dist/cli.js show /path/to/project --format json
```

The output includes:

| Field | Description |
|---|---|
| Goal | The session goal extracted from the first substantial user message |
| Files touched | All files relay tracked, with op counts (Read/Edit/Write) and change counts |
| Journal | All entries written to `.relay/journal.md` |
| Constraints | User-stated constraints relay captured (always/never/must/prefer) |
| Recent errors | Last 5 tool errors from the transcript |
| Recent commands | Last 8 bash commands with their kind and failure status; failed commands include the first line of captured error output |
| Brief size | Char count and estimated token count of the assembled brief |

If `.relay/` does not exist yet, `relay show` prints a clear message and exits 0 — it never errors on a fresh project.

## How it works

relay installs four standard Claude Code hooks:

- **Stop** -- After every assistant turn, relay reads the transcript and refreshes a deterministic brief in `.relay/`. No model call, no latency; it is a fast local computation. This runs every turn so the brief is always current.
- **PreCompact** -- Before compaction, relay does one final brief refresh. It cannot steer what Claude Code compacts or what summary it writes, but it ensures the brief is up to date before that happens.
- **SessionStart** -- When the session resumes after a `/clear` or `/compact`, relay reads the brief from `.relay/` and injects it as `additionalContext`. After a `/compact`, this layers exact facts (files, changes, commands, constraints) on top of Claude's lossy prose summary. After a `/clear`, it repopulates the wiped context from scratch.
- **/relay command** -- An explicit on-demand handoff. Run `/relay` any time to force an immediate brief refresh and injection without waiting for a hook.

State lives in `.relay/` (add it to `.gitignore`). Three files are written: `facts.json` (raw structured facts), `brief.md` (the rendered handoff brief), and `state.json` (offset tracking).

The brief is token-budgeted to approximately 3k tokens, so very large sessions are summarized at the tail.

## Install

relay is a Claude Code plugin. Once published to the plugin marketplace, add it via:

```
/plugin install relay
```

To build from source (pre-publish):

```
npm install
npm run build
```

Then register the hooks and plugin manifest with Claude Code by pointing it at this directory.

## Continuation benchmark

relay includes a benchmark (`bench/`) that measures how much of full-context performance survives across a `/compact` event. Three arms are compared:

- **Ceiling** -- full context, no compaction; the best possible score.
- **Baseline** -- standard `/compact`, no relay.
- **Relay** -- `/compact` with relay re-injection.

The benchmark poses tasks (bug root cause, library choice, constraint recall) that require specific knowledge from the session. Each arm's answers are scored for recall of key facts.

### Offline smoke run (free)

To validate the whole pipeline (task loading, all three arms, scoring, and the fidelity math) end to end with zero API calls and zero cost, run the deterministic dry run:

```
npm run bench -- --dry-run
```

(or set `RELAY_BENCH_DRY_RUN=1`). It injects a deterministic mock model and judge instead of spawning `claude`, so it makes no model calls. Use it to confirm the harness works before paying for a real run; the numbers are fixed and not a measurement of relay's quality.

### Real run (gated, paid)

The real benchmark requires the `claude` CLI and an active, authenticated Claude Code session, and it makes real model calls:

```
npm run bench
```

This is a gated job that spends money. The fidelity improvement relay provides depends on your session content, model, and context length -- you must measure it on your own setup. Do not rely on any number stated elsewhere.

## Extraction guarantees

relay extracts facts deterministically from the transcript without making any model calls. Each category of fact has specific guarantees:

| Category | Guarantee |
|---|---|
| **Files** | Every path passed to Edit, Write, or Read is recorded with the operations performed. Deduplicated by path; multiple ops on the same file are merged into one entry. Capped at 50 most-recent files. |
| **Changes** | Every Edit (anchor + replacement) and Write (new content) is recorded verbatim, redacted. In the handoff brief, the most recent change per file is shown (older edits to the same file are deduplicated), so the brief reflects current state rather than full history. |
| **Failed commands with errors** | When a Bash command fails (non-zero exit), the error output from the correlated tool_result is captured and attached to the CommandRecord. In the brief, a failed command reads `` `cmd` [kind] FAILED: <error snippet> `` so the next session sees exactly what broke. Correlation uses tool_use/tool_result IDs for accuracy with parallel calls; falls back to adjacency for older transcripts. |
| **User constraints** | Sentences containing explicit constraint language are extracted verbatim. Recognised keywords: `always`, `never`, `don't` / `don't` (ASCII + Unicode apostrophe), `do not`, `prefer`, `must`, `avoid`, `ensure`, `make sure`, `should not`, `shall not`, `require`. Constraints are deduplicated case-insensitively so repeated messages do not accumulate duplicates. Capped at 20. |
| **Goal** | The session-level objective: the first user message with ≥15 words. Set once, never overwritten, so the original task statement survives. |
| **Latest directive (nextStep)** | The most recent user message with ≥10 words. Updated every turn, so the brief always reflects the current working intent alongside the original goal. Shown as a `**Latest directive:**` annotation in the Goal section when it differs from the goal. |
| **Errors** | Non-empty error text from isError tool_results. Capped at 20. Only non-empty strings are recorded. |
| **Todos** | The full TodoWrite payload from the most recent call (previous todos are replaced). |
| **Transcript shapes** | `thinking` blocks (internal model reasoning) are skipped; they do not emit events or inflate turn count. `tool_result` content may be an array of typed blocks (as returned by the Claude API); text is extracted from each block rather than JSON-serialised. Unknown block types are skipped without crashing. Missing fields (no `file_path`, no `command`, empty `result`) are handled gracefully. |

All extracted text is run through `redactSecrets` before storage.

## Security: redaction guarantees

relay applies secret redaction (`redactSecrets`) to every value before it reaches disk. The following patterns are masked to `[REDACTED]` in `facts.json`, `brief.md`, and any text injected at `SessionStart`:

| Category | Patterns detected |
|---|---|
| Anthropic / OpenAI | `sk-ant-*`, `sk-[A-Za-z0-9_-]{16,}` |
| Stripe | `sk_live_*`, `sk_test_*`, `pk_live_*`, `pk_test_*` (24+ char suffix) |
| AWS | `AKIA[0-9A-Z]{12,}` access key IDs |
| GitHub | `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_` tokens; `github_pat_` fine-grained PATs |
| Slack | `xoxb-`, `xoxp-`, `xoxa-`, `xoxs-` tokens |
| Google | `AIza[35 chars]` API keys |
| JWTs | `eyJ<header>.<payload>.<signature>` (three base64url segments) |
| PEM private keys | `-----BEGIN * PRIVATE KEY-----` blocks (body redacted, markers preserved) |
| Connection strings | `scheme://user:PASSWORD@host` — password masked, host preserved; handles passwords containing `@` |
| Name=value assignments | Variables whose names contain `SECRET`, `TOKEN`, `PASSWORD`, `API_KEY`, `ACCESS_KEY`, or `PRIVATE_KEY`; captures quoted values and multi-word unquoted values to end of line |
| Bearer tokens | `Authorization: Bearer <token>` |

**Journal redaction.** The journal (`.relay/journal.md`) is written by the model and cannot be sanitised at write time. relay applies `redactSecrets` to the raw journal text on every read before assembling `brief.md`, so credentials accidentally recorded in the journal do not propagate to the injected brief.

**Limitations.** Redaction is regex-based; custom secret formats or highly obfuscated values may not be caught. Add `.relay/` to `.gitignore` so the directory is never committed. Do not store canonical secrets in the transcript or journal.

## Limitations

- Static facts (files, changes, commands, constraints) are always current because relay reads the transcript deterministically. The synthesized "why" in Decisions depends on what you have written in `.relay/journal.md` and on what the compaction summary captures.
- PreCompact cannot change what Claude Code compacts or how it summarizes. relay layers on top of that summary; it does not replace it.
- v1 targets Claude Code only.
- The brief is token-budgeted (~3k tokens). Sessions with a very large number of files or changes will have the brief truncated.

## License

MIT. See [LICENSE](LICENSE).
