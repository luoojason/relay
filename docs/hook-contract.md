# Claude Code hook contract (confirmed 2026-06-20)

Verified against the official docs (code.claude.com/docs/en/hooks.md, hooks-guide.md, plugins-reference.md). This is the contract the adapters and `hooks/hooks.json` must match.

## Headline finding (changes the design)

**PreCompact CANNOT steer compaction.** It can only `block` or allow; there is no way to inject instructions into the summarization prompt. So the spec's "feed compaction a high-fidelity schema" is not possible.

**SessionStart fires on BOTH `source: "compact"` and `source: "clear"`** and can inject `additionalContext`. Therefore relay re-injects the high-fidelity brief via SessionStart for *both* events. This is simpler than the original two-path design and is the documented fallback we pre-approved.

Net effect: after a compact, Claude's built-in (lossy) summary is in context AND relay layers the verbatim-facts brief on top (strictly better than /compact alone). After a clear, relay repopulates the wiped context.

## PreCompact

Stdin: `{ session_id, transcript_path, cwd, hook_event_name: "PreCompact", trigger: "manual" | "auto" }`

Output: exit 0 with no output to allow; `{ "decision": "block", "reason": "..." }` to block. No steering.

relay use: a refresh-only hook. Read the transcript, refresh `.relay/facts.json` + `brief.md` so the brief is maximally current at the compaction moment, then exit 0 (no output). Belt-and-suspenders alongside the Stop hook.

## SessionStart

Stdin: `{ session_id, transcript_path, cwd, hook_event_name: "SessionStart", source: "startup" | "resume" | "clear" | "compact", model?, agent_type?, session_title? }`

Output (to inject context):
```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "..."
  }
}
```
(Plain stdout text is also accepted as context, but relay uses the structured form.)

relay use: when `source` is `clear`, `compact`, or `resume`, read `.relay/brief.md` and emit it as `additionalContext` together with the standing journal instruction. On `startup` with no brief, emit nothing.

## Stop

Stdin: `{ session_id, transcript_path, cwd, permission_mode, hook_event_name: "Stop", tool_name, turn_index }`

Output: exit 0 with no output is a valid no-op.

relay use: every turn, incrementally refresh `.relay/facts.json` + `brief.md` from the transcript. No model call. Exit 0, no output.

## Transcript JSONL

Location: `~/.claude/projects/<encoded-cwd>/<session>.jsonl`, line-delimited JSON, one message/event per line. The internal schema is not formally documented, so the parser must be defensive: observed shape is a top-level object with `type` ("user"/"assistant"/...) and a `message` object carrying `role` and `content` (a string, or an array of blocks). Tool calls appear as content blocks `{ type: "tool_use", name, input }` in assistant messages; results as `{ type: "tool_result", content, is_error }` in user messages. Parse what matches and skip anything that does not.

## Plugin packaging

```
relay/
  .claude-plugin/plugin.json     # manifest only
  hooks/hooks.json               # hook config at plugin root
  commands/relay.md              # slash command -> /relay (namespaced /relay:relay)
  dist/cli.js                    # bundled engine, called by hooks
```

`plugin.json`: `{ name, description, version, author, hooks: "./hooks/hooks.json" }`.

`hooks/hooks.json` entries use matchers and command strings; `${CLAUDE_PLUGIN_ROOT}` resolves to the plugin dir. Commands call the bundled engine, e.g.:
```json
{
  "hooks": {
    "SessionStart": [
      { "matcher": "compact|clear|resume",
        "hooks": [ { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/dist/cli.js\" sessionstart" } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/dist/cli.js\" stop" } ] }
    ],
    "PreCompact": [
      { "hooks": [ { "type": "command", "command": "node \"${CLAUDE_PLUGIN_ROOT}/dist/cli.js\" precompact" } ] }
    ]
  }
}
```
(Confirm matcher syntax for SessionStart source values during Task 9; if a single regex matcher is not supported, register separate entries per source.)
