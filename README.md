# relay

Every time you run `/compact` or `/clear` in Claude Code, the agent gets dumber. It forgets the exact files it was editing, the precise changes it made, the commands that failed, and the hard constraints you told it to follow. The built-in compaction prose-summarizes everything, and facts get mangled or dropped entirely.

relay keeps it smart.

## What it does

relay re-injects a high-fidelity handoff brief on `/clear`, `/compact`, and session resume. Facts are kept verbatim -- file paths, exact before/after changes, command output, errors, and your stated constraints. Only the "why" (rationale, architecture decisions) is synthesized from your journal. Built-in `/compact` loses quality because it prose-summarizes facts; relay does not.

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

## Limitations

- Static facts (files, changes, commands, constraints) are always current because relay reads the transcript deterministically. The synthesized "why" in Decisions depends on what you have written in `.relay/journal.md` and on what the compaction summary captures.
- PreCompact cannot change what Claude Code compacts or how it summarizes. relay layers on top of that summary; it does not replace it.
- v1 targets Claude Code only.
- The brief is token-budgeted (~3k tokens). Sessions with a very large number of files or changes will have the brief truncated.

## License

MIT. See [LICENSE](LICENSE).
