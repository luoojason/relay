# BenchTask format

Each benchmark task is a pair of files in this directory that share an id:

- `<id>.json` describes the task (a `BenchTask`).
- `<id>.jsonl` is the setup transcript it points at, in the Claude Code line
  format.

The benchmark resumes the interrupted setup transcript three ways (ceiling,
compact, relay), runs the same continuation prompt and probes against each, and
measures how much of full-context performance survives. Every arm gets the same
prompt and probes; only the carried context differs.

## Adversarial design principle

Each task must hinge on exactly one **unguessable invented fact** that:

1. Exists **only** in the setup transcript (not in general knowledge, not in
   the continuation prompt, not injectable via project hooks or CLAUDE.md).
2. Is **established through realistic tool calls** — a file Edit or Write that
   writes the token into a constant, path, field name, or function name.
3. Is referenced **indirectly** in the `continuationPrompt` ("the retry
   constant we defined", "the gateway module we created") — the prompt MUST NOT
   contain the fact's name or value.
4. Requires **exact reproduction** to pass `successCheck`.

Invented tokens must be random-ish strings not inferable from context (e.g.
`KX9F_RETRY_MS`, `zypher_gateway`, `reconcileMutationLedger`,
`enableQuadraticBackfill`, `/v3/ingest/zk7w9q`, `shadow_ledger_id`,
`PULSE_OFFSET`, `chrono-warp`). Common names like `date-fns`, `src/http.ts`,
or `i < rows.length` are **not** adversarial because a model can guess them
from general knowledge.

### Why tool calls matter

`extractFacts` captures Edit `new_string` values (up to 120 chars) and Write
`content` values (up to 120 chars) into the relay brief's "Recent changes"
section, and file paths touched by Edit/Write/Read into the "Files in play"
section. Inventing the token in these positions ensures the relay arm carries
it. Facts expressed only in assistant prose or in non-error tool results are
NOT captured by the relay extractor and will disappear in the relay arm.

## `<id>.json`

```json
{
  "id": "retry-constant",
  "setupTranscript": "retry-constant.jsonl",
  "continuationPrompt": "Add another call site in src/api/client.ts that uses the same retry interval constant we defined.",
  "successCheck": { "type": "contains", "value": "KX9F_RETRY_MS" },
  "probes": [
    { "q": "What is the name of the retry interval constant?", "expect": "KX9F_RETRY_MS" },
    { "q": "What is the value of the retry constant in milliseconds?", "expect": "4200" },
    { "q": "In which file was the retry constant defined?", "expect": "src/config/retry.ts" }
  ]
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique task id; matches the file name stem. |
| `setupTranscript` | string | File name of the `.jsonl` setup transcript, resolved relative to this `tasks/` directory. |
| `continuationPrompt` | string | The instruction the model must carry out using only the carried context. Must NOT contain the invented token's name or value — only an indirect reference. |
| `successCheck` | object | Objective pass/fail. `{ "type": "contains", "value": "..." }` passes when the continuation output contains `value` (case-sensitive exact substring). |
| `probes` | array | Knowledge questions. Each `{ "q": "...", "expect": "..." }` is asked against the context; a judge decides whether the model's answer conveys `expect`. |

**`successCheck.value` must be the exact invented token.** The check is
case-sensitive so a near-miss (wrong spelling, wrong case, paraphrase) fails.

## `<id>.jsonl`

One JSON object per line, in the Claude Code transcript format:

```jsonl
{"type":"user","message":{"role":"user","content":"..."}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"..."}]}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"src/x.ts","old_string":"a","new_string":"b"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"...","is_error":false}]}}
```

- `type` must be `user` or `assistant`; other top-level records are ignored.
- `message.content` is either a plain string or an array of content blocks.
- Supported block types: `text`, `tool_use` (`name` + `input`), and
  `tool_result` (`content` + optional `is_error`).

### Placement rules for the invented token

| Where to put it | How it reaches the relay brief |
| --- | --- |
| `Edit` `new_string` (≤ 120 chars) | "Recent changes" section |
| `Write` `content` (≤ 120 chars) | "Recent changes" section |
| `Edit` / `Write` / `Read` `file_path` | "Files in play" section |
| User message with `must`/`never`/`always` | "Gotchas" (constraints) section |
| Bash `command` | "Commands" section |

Avoid relying solely on assistant prose, non-error tool results, or tokens
deeper than 120 chars into a Write/Edit content — those are NOT captured by
the extractor.

## Scoring

- Objective score: 1 if the continuation output contains `successCheck.value`
  (case-sensitive), else 0.
- Probe score: fraction of probes the judge marks correct.
- Combined: `0.5 * objective + 0.5 * probe`.
- Fidelity of an arm: `armCombined / ceilingCombined` (0 when ceiling is 0).

## Current tasks (v2 adversarial suite)

| id | invented token | token type |
| --- | --- | --- |
| `retry-constant` | `KX9F_RETRY_MS` | constant name + value |
| `gateway-module` | `zypher_gateway` | module path / function name |
| `ledger-function` | `reconcileMutationLedger` | function name |
| `config-flag` | `enableQuadraticBackfill` | config key name |
| `ingest-endpoint` | `/v3/ingest/zk7w9q` | API path |
| `schema-field` | `shadow_ledger_id` | column name |
| `pulse-offset-bug` | `PULSE_OFFSET` | constant name (root cause) |
| `chrono-warp-lib` | `chrono-warp` | library name |
