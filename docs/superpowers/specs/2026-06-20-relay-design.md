# relay — Design Spec

**Date:** 2026-06-20
**Status:** Approved (brainstorm), pending spec review
**Working name:** relay (provisional; rename allowed at implementation)
**One-liner:** A Claude Code plugin that makes clearing or compacting a session keep nearly all of its intelligence, by handing off a high-fidelity brief into the fresh context.

## Problem

When a Claude Code session is compacted (`/compact`, or automatic at the context limit) or cleared (`/clear`), it gets noticeably dumber: it loses exact file paths, the precise changes made, the specific decisions and their rationale, and user-stated constraints. Built-in `/compact` prose-summarizes everything, including facts, which is exactly what it should keep verbatim. For people who lean on long agent sessions ("vibecoders"), clearing feels like a loss, so they avoid it and let context rot instead.

relay makes the handoff lossless where it can be (facts kept verbatim) and smart where it must be (the "why" synthesized), so a cleared/compacted session continues as if nothing happened.

## Goals (v1)

- A Claude Code plugin that works automatically and transparently (no habit to learn).
- Fix both the compact and clear paths: re-inject a high-fidelity, fact-preserving brief via SessionStart (which fires on `source` compact and clear). [Updated 2026-06-20: PreCompact cannot steer compaction, see docs/hook-contract.md; SessionStart re-injection covers both events.]
- Key-free: all synthesis runs on the live session the user already pays for (no API key, no extra cost).
- A continuation benchmark that produces a defensible fidelity number (relay% vs compact% vs full-context ceiling) and serves as the regression gate.

## Non-Goals (v1, deferred on purpose)

- No continuous external daemon / cross-session MCP memory server (that is the approach-C v2).
- No non-Claude-Code agents (Cursor, Codex) in v1.
- No hosted/cloud component.
- No reliance on an API key. The journal degrades gracefully if the agent does not maintain it.

## Architecture (approach A: hooks + refreshed brief + SessionStart re-injection)

State lives in `.relay/` in the project root (inspectable; the plugin recommends gitignoring it):
- `facts.json` — latest deterministic extraction from the transcript.
- `journal.md` — the agent-maintained running log of decisions and rationale ("why").
- `brief.md` — the assembled handoff artifact injected on resume.
- `state.json` — bookkeeping (last parsed byte offset, last summary, timestamps).

Two events, handled where relay can actually intervene:

**Both paths via SessionStart re-injection.** [Updated 2026-06-20 after hook-contract verification: PreCompact cannot steer compaction, but SessionStart fires on `source` = compact AND clear, so one mechanism covers both.] A Stop hook (after each assistant turn) cheaply refreshes `facts.json`/`brief.md` deterministically, so the brief is always current even before an unannounced `/clear`. The PreCompact hook does a final refresh right before compaction (it cannot steer the summary, only refresh our brief). The synthesized "why" stays key-free via a small standing instruction (injected at SessionStart) that has the agent append one-liners to `journal.md` as it makes decisions. The SessionStart hook (`source` = compact/clear/resume) reads `brief.md` and injects it as `additionalContext`. After a compact this layers exact facts on top of Claude's lossy summary; after a clear it repopulates the wiped context.

**Safety net.** A `/relay` slash command has the live session synthesize a full brief on demand (useful right before a deliberate clear; also the manual fallback if hooks are unavailable).

All four are stock Claude Code integration points (PreCompact, Stop, SessionStart hooks; slash command).

## The brief schema and the extraction/synthesis split

`brief.md` sections, each tagged by source:

| Section | Source | Content |
|---|---|---|
| Goal | synthesized | 1-2 sentences: what we are building |
| Current task & status | deterministic todos + synthesized | where we are mid-stream |
| Files in play | deterministic | every file touched: exact path + one-line role + last-touched order |
| Recent changes | deterministic | last N edits: file + anchor + the actual change text, not a paraphrase |
| Decisions & rationale | synthesized | the "why" log |
| Next steps / open questions | deterministic todos + synthesized | what to do next |
| Gotchas & constraints | extracted errors + synthesized | what bit us, env limits, stated user preferences |
| Commands & env | deterministic | key commands (test/build/run), branch, cwd |

**Deterministic extractor** (parses session JSONL, no model, incremental by byte offset):
- Files touched <- Edit/Write/Read tool calls (path + op + order)
- Recent changes <- Edit old/new strings + Write payloads, kept verbatim
- Commands & errors <- Bash tool calls and their results (flag tests/builds/installs; capture failures)
- Current task <- latest TodoWrite state
- Branch/cwd <- git/env lines
- Candidate constraints <- user messages containing always/never/don't/prefer/must (surfaced as low-confidence)

**Synthesis** (key-free): the standing instruction has the agent maintain `journal.md`; the PreCompact-steered compaction and the `/relay` command produce the structured narrative. `assembleBrief(facts.json, journal.md, lastSummary) -> brief.md` merges them, token-budgeted (cap each section, prioritize recency) so re-injection stays cheap and does not itself bloat the fresh context.

Thesis: `/compact` summarizes facts and loses them; relay preserves facts verbatim and only summarizes the "why."

## Continuation benchmark (proves the claim, gates regressions)

**Corpus:** multi-step coding tasks engineered so that finishing requires remembering specific earlier context (a chosen library, a stated constraint, a bug's root cause, a file's structure). Each task has a scripted setup phase and a continuation point with an objective success check.

**Three arms** (same model, same continuation prompt; only carried context differs):
- Ceiling — resume with full transcript (upper bound).
- Baseline — resume after built-in `/compact`.
- relay — resume after relay's handoff (brief injected, raw context cleared).

**Scoring:** objective task completion (% acceptance criteria / tests) + fact-survival probes (fixed questions scored by an LLM judge against ground truth), normalized to the ceiling. Report `relay%` vs `compact%`, e.g. "recovers 94% of full-context performance vs /compact's 71%, n=12 tasks x 3 reps."

**Harness:** automated via headless `claude -p` / Agent SDK — replay setup, trigger each handoff mechanism, run continuation + probes, score, aggregate. Non-determinism handled by repetitions + reported variance; the LLM judge gets a small validation pass.

**Honest framing:** "near-100%" stated as "recovers ~9X% of full-context performance on this task set," with n, variance, and task-type caveats. No literal "100%."

## Packaging, components, testing

**Distribution:** a Claude Code plugin (installable via a plugin marketplace). The engine is bundled built (`dist/`) inside the plugin so hooks call `node ${CLAUDE_PLUGIN_ROOT}/dist/cli.js <cmd>` with no per-turn npx/network latency.

**File layout (Node/TS, ESM):**
```
relay/
  .claude-plugin/plugin.json     # manifest: hooks + command
  hooks/hooks.json               # PreCompact, Stop, SessionStart -> node dist/cli.js ...
  commands/relay.md              # /relay slash command
  src/
    cli.ts                       # dispatch: extract | precompact | sessionstart | handoff
    transcript.ts                # parse session JSONL incrementally (by byte offset)
    extract.ts                   # events -> facts.json
    journal.ts                   # read/append journal.md
    assemble.ts                  # facts + journal + lastSummary -> brief.md (token-budgeted)
    precompact.ts                # hook adapter: high-fidelity compaction instructions
    sessionstart.ts              # hook adapter: additionalContext from brief.md
    state.ts / types.ts
  bench/  tasks/*.json  harness.ts  score.ts
  test/...   package.json tsconfig tsup vitest README LICENSE
```

**Boundaries:** parser knows only JSONL->events; extractor only events->facts; assembler only facts->brief (token budget); hook adapters are the only code touching Claude Code's stdin/stdout JSON contract. Each unit tests in isolation.

**Performance:** the Stop hook runs every turn, so extraction is incremental (store offset, parse only new lines) and makes no model calls; target <200ms.

**Testing (TDD):** unit tests for parser (fixture JSONL->events), extractor, assembler (budget enforced), journal, and each hook adapter (stdin JSON->correct stdout shape); an integration test assembling a full `brief.md` from a fixture session; the benchmark harness smoke-tested on one tiny task (full run is a separate gated job, not unit CI).

## Implementation defaults (decisions made during design)

- Language/runtime: TypeScript, ESM, Node >= 18. Build with tsup; test with vitest. Minimal runtime deps.
- State dir `.relay/` in project root; the plugin documents gitignoring it.
- Brief token budget: target ~2-4k tokens; per-section caps; recency-prioritized.
- Hook scripts bundled in the plugin (no npx at hook time).

## Build-time verification (a real risk)

The design assumes Claude Code's current hook contract supports: PreCompact injecting custom compaction instructions, and SessionStart returning `additionalContext` (with a `source` discriminator for clear/resume/startup). Confirm the exact schema against Claude Code docs (claude-code-guide) BEFORE writing the adapters. Fallback if PreCompact steering is unsupported: rely on the `/relay` command + SessionStart-only injection (deterministic facts + journal), which still beats `/compact` on the clear path.

## Success criteria (v1)

- Plugin installs; hooks fire correctly (PreCompact steers compaction, Stop refreshes facts, SessionStart injects on clear).
- Live demo: do work, `/clear`, and the fresh session correctly continues (knows files, decisions, next steps).
- Benchmark yields relay% clearly above compact% and near ceiling on ~8-15 tasks.
- Stop-hook overhead negligible (<200ms typical).
- README leads with the pain ("clearing makes your agent dumb") + the benchmark number + a before/after demo, plus an honest limitations section.

## Risks

- Hook contract correctness (verify against docs before coding adapters).
- The benchmark number must come out clearly in relay's favor; build the harness early to de-risk the whole premise before polishing.
- Journal depends on agent compliance; graceful degradation via deterministic facts + steered compaction covers the gap.
- Injected brief token cost vs benefit; enforce the budget.
