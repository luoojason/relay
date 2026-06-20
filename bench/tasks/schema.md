# BenchTask format

Each benchmark task is a pair of files in this directory that share an id:

- `<id>.json` describes the task (a `BenchTask`).
- `<id>.jsonl` is the setup transcript it points at, in the Claude Code line
  format.

The benchmark resumes the interrupted setup transcript three ways (ceiling,
compact, relay), runs the same continuation prompt and probes against each, and
measures how much of full-context performance survives. Every arm gets the same
prompt and probes; only the carried context differs.

## `<id>.json`

```json
{
  "id": "library-choice",
  "setupTranscript": "library-choice.jsonl",
  "continuationPrompt": "Add a date format helper and name the library you import from.",
  "successCheck": { "type": "contains", "value": "date-fns" },
  "probes": [
    { "q": "Which date library is this project standardized on?", "expect": "date-fns" },
    { "q": "Why was that library chosen over moment?", "expect": "bundle size" }
  ]
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique task id; matches the file name stem. |
| `setupTranscript` | string | File name of the `.jsonl` setup transcript, resolved relative to this `tasks/` directory. |
| `continuationPrompt` | string | The instruction the model must carry out using only the carried context. |
| `successCheck` | object | Objective pass/fail. `{ "type": "contains", "value": "..." }` passes when the continuation output contains `value` (case-insensitive). |
| `probes` | array | Knowledge questions. Each `{ "q": "...", "expect": "..." }` is asked against the context; a judge decides whether the model's answer conveys `expect`. |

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

### Design guidance

Each transcript should accumulate exactly one discriminating fact that the
continuation cannot get right without the carried context: a library decision, a
hard constraint, a discovered root cause, and so on. Keep transcripts small and
handcrafted. Surface the fact through tool calls (file paths, edits, commands)
where possible so it survives into the relay brief, not only through prose.

## Scoring

- Objective score: 1 if the continuation output contains `successCheck.value`,
  else 0.
- Probe score: fraction of probes the judge marks correct.
- Combined: `0.5 * objective + 0.5 * probe`.
- Fidelity of an arm: `armCombined / ceilingCombined` (0 when ceiling is 0).
