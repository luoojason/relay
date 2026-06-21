# bench-v2: Adversarial Benchmark Redesign Report

## Problem with v1

The original 3 tasks (`library-choice`, `constraint`, `bug-root-cause`) were
solvable without carried context: `date-fns` is a well-known package, `src/http.ts`
is a guessable generic wrapper path, and `i < rows.length` is standard JS
knowledge. The relay arm scored 120% of ceiling because the model derived the
answer from general knowledge rather than from the transcript.

## Fix (core idea)

Each task now hinges on a single **unguessable invented token** that exists only
in the setup transcript, embedded through realistic tool calls (Edit/Write
`new_string` or `file_path`). The continuation prompt references the fact
indirectly; the exact token never appears in the prompt itself. A correct
continuation proves the fact survived the context handoff.

## 8 New Adversarial Tasks

| Task ID | Invented token | Token type | Placed in |
|---|---|---|---|
| `retry-constant` | `KX9F_RETRY_MS` | constant name+value (4200) | Edit `new_string` |
| `gateway-module` | `zypher_gateway` | module path / fn name | Write `file_path` + `content` |
| `ledger-function` | `reconcileMutationLedger` | function name | Write `content` + Edit `new_string` |
| `config-flag` | `enableQuadraticBackfill` | config key | Edit `new_string` (×2 files) |
| `ingest-endpoint` | `/v3/ingest/zk7w9q` | API path | Write `content` |
| `schema-field` | `shadow_ledger_id` | column name | Write `content` + Edit `new_string` |
| `pulse-offset-bug` | `PULSE_OFFSET` | constant name (root cause) | Edit `old_string` + `new_string` |
| `chrono-warp-lib` | `chrono-warp` | library name | Bash `command` + Write `content` + user constraint |

All tokens are random-ish identifiers not inferable from the continuation
prompt or general knowledge.

## Changes to bench/score.ts

`scoreObjective` is now **case-sensitive**: removed `.toLowerCase()` on both
sides. This means a near-miss (wrong case, paraphrase) correctly scores 0.
Invented tokens are distinctive enough (uppercase, camelCase, or slug-with-slashes)
that real model outputs will match exactly when the fact was carried, and fail
when it was not.

Added 2 new unit tests asserting:
- `scoreObjective` returns 1 when the exact token is present.
- `scoreObjective` returns 0 when case differs (near-miss).
- `scoreObjective` returns 0 for invented path token absent.

## Changes to bench/run.ts

Added `mkdtemp` + `tmpdir` imports. `getBenchCwd()` lazily creates one temp
directory per benchmark run and passes it as `cwd` to every `claude -p`
invocation. This prevents the nested claude process from loading this project's
`CLAUDE.md` and receiving project-level context injection, which was a
contamination vector for the relay arm (hook-injected facts could masquerade
as relay-carried facts).

## Changes to bench/tasks/schema.md

Documented the adversarial design principle, placement rules for tokens
(which extractFacts fields flow to which relay brief sections), the
case-sensitive `successCheck`, and the updated task table.

## Changes to test files

`test/score.test.ts`: replaced the case-insensitive test with case-sensitive
pass/fail tests using the new invented-token convention. Total score tests
increased from 9 to 11.

`test/harness.test.ts`: replaced `SEED_IDS` with `ALL_TASK_IDS` (8 entries),
updated all transcript/task references from old IDs to new ones
(`retry-constant`, `gateway-module`), updated `runBenchmark` length assertion
from 3 to 8.

## Test Results

```
Tests  127 passed (127)   [was 125]
TypeScript: 0 errors
```

The mock-model test verifies the key property: ceiling and relay arms carry
the invented token (relay brief contains it via Recent changes / Files in play
sections); compact arm returns a generic summary that drops it. This makes
`relay > compact` in the mock run, which is the baseline invariant we care about.
