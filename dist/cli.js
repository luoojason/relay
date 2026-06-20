#!/usr/bin/env node

// src/cli.ts
import { pathToFileURL } from "url";

// src/state.ts
import { access, mkdir, readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";
function relayPaths(cwd) {
  const dir = join(cwd, ".relay");
  return {
    dir,
    facts: join(dir, "facts.json"),
    journal: join(dir, "journal.md"),
    brief: join(dir, "brief.md"),
    state: join(dir, "state.json")
  };
}
async function readJson(path) {
  try {
    const text = await readFile(path, "utf8");
    return JSON.parse(text);
  } catch {
    return null;
  }
}
async function writeJson(path, obj) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(obj, null, 2), "utf8");
}
async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") {
      return "";
    }
    throw err;
  }
}
async function writeText(path, s) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, s, "utf8");
}
async function ensureRelayDir(cwd) {
  const { dir } = relayPaths(cwd);
  await mkdir(dir, { recursive: true });
  const gitignore = join(dir, ".gitignore");
  try {
    await access(gitignore);
  } catch {
    await writeFile(gitignore, "*\n", "utf8");
  }
}

// src/transcript.ts
import { open, stat } from "fs/promises";
function blocksFromContent(content) {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  if (Array.isArray(content)) {
    return content;
  }
  return [];
}
function stringifyContent(content) {
  if (typeof content === "string") return content;
  if (content == null) return "";
  return JSON.stringify(content);
}
function parseRecord(raw) {
  const topKind = raw.type === "user" ? "user" : raw.type === "assistant" ? "assistant" : null;
  if (!topKind) return [];
  const content = raw.message?.content;
  const blocks = blocksFromContent(content);
  const events = [];
  for (const block of blocks) {
    if (block.type === "tool_use") {
      events.push({
        kind: "tool_use",
        tool: block.name ?? "",
        input: block.input ?? {},
        id: block.id
      });
    } else if (block.type === "tool_result") {
      events.push({
        kind: "tool_result",
        result: stringifyContent(block.content),
        isError: !!block.is_error,
        toolUseId: block.tool_use_id
      });
    } else {
      const text = block.text ?? "";
      events.push({ kind: topKind, text });
    }
  }
  return events;
}
function parseEvents(jsonl) {
  const events = [];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const raw = JSON.parse(trimmed);
      events.push(...parseRecord(raw));
    } catch {
    }
  }
  return events;
}
async function readNewEvents(path, fromOffset) {
  let size;
  try {
    const info = await stat(path);
    size = info.size;
  } catch {
    return { events: [], newOffset: fromOffset };
  }
  if (fromOffset >= size) {
    return { events: [], newOffset: fromOffset };
  }
  const len = size - fromOffset;
  const buf = Buffer.alloc(len);
  const fh = await open(path, "r");
  try {
    await fh.read(buf, 0, len, fromOffset);
  } finally {
    await fh.close();
  }
  const text = buf.toString("utf8");
  const lastNewline = text.lastIndexOf("\n");
  const complete = lastNewline === -1 ? "" : text.slice(0, lastNewline + 1);
  const consumed = fromOffset + Buffer.byteLength(complete, "utf8");
  const events = parseEvents(complete);
  return { events, newOffset: consumed };
}

// src/redact.ts
var MASK = "[REDACTED]";
function redactSecrets(s) {
  if (!s) return s;
  let out = s;
  out = out.replace(/(:\/\/[^:\s/@]+:)([^@\s]+)(@)/g, `$1${MASK}$3`);
  out = out.replace(
    /(\b[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY|ACCESS_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*[:=]\s*)(\S+)/gi,
    `$1${MASK}`
  );
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]+/g, `$1${MASK}`);
  out = out.replace(/AKIA[0-9A-Z]{12,}/g, MASK);
  out = out.replace(/sk-[A-Za-z0-9_-]{16,}/g, MASK);
  out = out.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, MASK);
  return out;
}

// src/extract.ts
var CAP_FILES = 50;
var CAP_CHANGES = 30;
var CAP_COMMANDS = 40;
var CAP_ERRORS = 20;
var CAP_CONSTRAINTS = 20;
function emptyFacts() {
  return {
    files: [],
    changes: [],
    commands: [],
    errors: [],
    todos: [],
    constraints: [],
    turnCount: 0
  };
}
function classifyCommand(cmd) {
  if (/test|vitest|pytest|jest/.test(cmd)) return "test";
  if (/build|tsc|compile/.test(cmd)) return "build";
  if (/\b(npm i|install|pip install|yarn add)\b/.test(cmd)) return "install";
  if (/^\s*git\b/.test(cmd)) return "vcs";
  return "other";
}
function trunc(s, n) {
  if (s.length <= n) return s;
  return s.slice(0, n) + "...";
}
function capArr(arr, cap) {
  if (arr.length <= cap) return arr;
  return arr.slice(arr.length - cap);
}
function extractFacts(events, prev) {
  const facts = prev ? {
    files: [...prev.files],
    changes: [...prev.changes],
    commands: [...prev.commands],
    errors: [...prev.errors],
    todos: [...prev.todos],
    constraints: [...prev.constraints],
    turnCount: prev.turnCount,
    branch: prev.branch,
    cwd: prev.cwd
  } : emptyFacts();
  let runningOrder = facts.files.length + facts.changes.length;
  const resultByToolUse = /* @__PURE__ */ new Map();
  for (const ev of events) {
    if (ev.kind === "tool_result" && ev.toolUseId) {
      resultByToolUse.set(ev.toolUseId, !!ev.isError);
    }
  }
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const next = events[i + 1];
    if (ev.kind === "tool_use") {
      const tool = ev.tool ?? "";
      const input = ev.input ?? {};
      if (tool === "Edit" || tool === "Write" || tool === "Read") {
        const filePath = typeof input["file_path"] === "string" ? input["file_path"] : "";
        if (filePath) {
          const existing = facts.files.find((f) => f.path === filePath);
          if (existing) {
            existing.ops.push(tool);
          } else {
            facts.files.push({ path: filePath, ops: [tool], order: runningOrder++ });
          }
        }
        if (tool === "Edit") {
          const oldString = typeof input["old_string"] === "string" ? input["old_string"] : "";
          const newString = typeof input["new_string"] === "string" ? input["new_string"] : "";
          facts.changes.push({
            file: filePath,
            anchor: trunc(redactSecrets(oldString), 40),
            change: trunc(redactSecrets(newString), 120)
          });
        } else if (tool === "Write") {
          const content = typeof input["content"] === "string" ? input["content"] : typeof input["file_text"] === "string" ? input["file_text"] : "";
          facts.changes.push({
            file: filePath,
            anchor: "(new file)",
            change: trunc(redactSecrets(content), 120)
          });
        }
      } else if (tool === "Bash") {
        const rawCmd = typeof input["command"] === "string" ? input["command"] : "";
        const cmd = redactSecrets(rawCmd);
        const failed = ev.id && resultByToolUse.has(ev.id) ? resultByToolUse.get(ev.id) : !!(next && next.kind === "tool_result" && next.isError);
        facts.commands.push({ cmd, kind: classifyCommand(cmd), failed });
      } else if (tool === "TodoWrite") {
        const rawTodos = Array.isArray(input["todos"]) ? input["todos"] : [];
        const todos = rawTodos.map((t) => {
          const item = t;
          return {
            content: typeof item["content"] === "string" ? item["content"] : String(item["content"] ?? ""),
            status: typeof item["status"] === "string" ? item["status"] : "pending"
          };
        });
        facts.todos = todos;
      }
    } else if (ev.kind === "tool_result") {
      if (ev.isError) {
        facts.errors.push(trunc(redactSecrets(ev.result ?? ""), 160));
      }
    } else if (ev.kind === "user") {
      const text = ev.text ?? "";
      if (/\b(always|never|don't|do not|prefer|must)\b/i.test(text)) {
        const sentences = text.split(/(?<=[.!?])\s+|(?<=\n)/);
        for (const sentence of sentences) {
          if (/\b(always|never|don't|do not|prefer|must)\b/i.test(sentence)) {
            facts.constraints.push(sentence.trim());
          }
        }
      }
    } else if (ev.kind === "assistant") {
      facts.turnCount++;
    }
  }
  facts.files = capArr(facts.files, CAP_FILES);
  facts.changes = capArr(facts.changes, CAP_CHANGES);
  facts.commands = capArr(facts.commands, CAP_COMMANDS);
  facts.errors = capArr(facts.errors, CAP_ERRORS);
  facts.constraints = capArr(facts.constraints, CAP_CONSTRAINTS);
  return facts;
}

// src/journal.ts
async function readJournal(cwd) {
  const { journal } = relayPaths(cwd);
  return readText(journal);
}

// src/assemble.ts
function estimateTokens(s) {
  return Math.ceil(s.length / 4);
}
var SECTION_CAP_FILES = 15;
var SECTION_CAP_CHANGES = 10;
var SECTION_CAP_COMMANDS = 12;
var PROTECTED = /* @__PURE__ */ new Set(["Decisions", "Gotchas", "Commands"]);
function buildSection(header, body) {
  return `## ${header}
${body}
`;
}
function assembleBrief(facts, journal, lastSummary, opts) {
  const budget = opts?.tokenBudget ?? 3e3;
  const summaryLines = lastSummary.trim().split("\n").filter((l) => l.trim());
  const goalText = summaryLines[0] ?? "";
  const journalLines = journal.split("\n").filter((l) => l.trim()).join("\n");
  const pendingTodos = facts.todos.filter((t) => t.status !== "done" && t.status !== "completed").map((t) => `- [ ] ${t.content}`).join("\n");
  const doneTodos = facts.todos.filter((t) => t.status === "done" || t.status === "completed").map((t) => `- [x] ${t.content}`).join("\n");
  const currentTaskBody = [pendingTodos, doneTodos].filter(Boolean).join("\n") || "_no active todos_";
  const recentFiles = facts.files.slice(-SECTION_CAP_FILES);
  const filesBody = recentFiles.length ? recentFiles.map((f) => `- ${f.path} (${f.ops.join(", ")})`).join("\n") : "_none_";
  const recentChanges = facts.changes.slice(-SECTION_CAP_CHANGES);
  const changesBody = recentChanges.length ? recentChanges.map((c) => `- **${c.file}**: \`${c.anchor}\` -> \`${c.change}\``).join("\n") : "_none_";
  const decisionsFromSummary = summaryLines.slice(1).join("\n");
  const decisionsBody = [journalLines, decisionsFromSummary].filter(Boolean).join("\n") || "_none_";
  const nextStepsBody = facts.todos.filter((t) => t.status !== "done" && t.status !== "completed").map((t) => `- ${t.content}`).join("\n") || "_none_";
  const gotchasLines = [
    ...facts.errors.map((e) => `- ${e}`),
    ...facts.constraints.map((c) => `- ${c}`)
  ];
  const gotchasBody = gotchasLines.length ? gotchasLines.join("\n") : "_none_";
  const recentCommands = facts.commands.slice(-SECTION_CAP_COMMANDS);
  const commandsBody = recentCommands.length ? recentCommands.map((c) => `- \`${c.cmd}\` [${c.kind}]${c.failed ? " FAILED" : ""}`).join("\n") : "_none_";
  const sections = [
    ["Goal", goalText || "_not yet defined_"],
    ["Current task", currentTaskBody],
    ["Files in play", filesBody],
    ["Recent changes", changesBody],
    ["Decisions", decisionsBody],
    ["Next steps", nextStepsBody],
    ["Gotchas", gotchasBody],
    ["Commands", commandsBody]
  ];
  const rendered = sections.map(([header, body]) => {
    const text = buildSection(header, body);
    return { header, text, tokens: estimateTokens(text), isProtected: PROTECTED.has(header) };
  });
  let result = "";
  let truncated = false;
  for (let i = 0; i < rendered.length; i++) {
    const sec = rendered[i];
    if (sec.isProtected) {
      if (estimateTokens(result + sec.text) <= budget) {
        result += sec.text;
      } else {
        truncated = true;
      }
      continue;
    }
    let reserve = 0;
    for (let j = i + 1; j < rendered.length; j++) {
      if (rendered[j].isProtected) reserve += rendered[j].tokens;
    }
    if (estimateTokens(result + sec.text) + reserve <= budget) {
      result += sec.text;
    } else {
      truncated = true;
    }
  }
  if (truncated) {
    result += "\n_(brief truncated to fit budget)_";
  }
  return result;
}

// src/hooks.ts
var STANDING_INSTRUCTION = "relay: as you work, append one concise line per real decision to .relay/journal.md (what changed and why). Record rationale, do not summarize.";
async function refresh(input) {
  const { cwd, transcript_path } = input;
  const paths = relayPaths(cwd);
  await ensureRelayDir(cwd);
  const state = await readJson(paths.state) ?? {
    lastOffset: 0,
    lastSummary: "",
    updatedAt: "",
    transcriptPath: ""
  };
  const samePath = transcript_path !== void 0 && state.transcriptPath === transcript_path;
  const fromOffset = samePath ? state.lastOffset : 0;
  let newOffset = fromOffset;
  let newEvents = [];
  if (transcript_path) {
    try {
      const result = await readNewEvents(transcript_path, fromOffset);
      newEvents = result.events;
      newOffset = result.newOffset;
    } catch {
    }
  }
  const priorFacts = await readJson(paths.facts) ?? void 0;
  const facts = extractFacts(newEvents, priorFacts);
  await writeJson(paths.facts, facts);
  const journal = await readJournal(cwd);
  const brief = assembleBrief(facts, journal, state.lastSummary);
  await writeText(paths.brief, brief);
  const updatedState = {
    lastOffset: newOffset,
    lastSummary: state.lastSummary,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    transcriptPath: transcript_path ?? state.transcriptPath ?? ""
  };
  await writeJson(paths.state, updatedState);
}
async function runStop(input) {
  await refresh(input);
}
async function runPreCompact(input) {
  await refresh(input);
  return "";
}
async function runSessionStart(input) {
  const { source, cwd } = input;
  if (source === "clear" || source === "compact" || source === "resume") {
    const paths = relayPaths(cwd);
    const brief = await readText(paths.brief);
    if (brief.trim()) {
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: brief + "\n\n" + STANDING_INSTRUCTION
        }
      });
    }
    return "";
  }
  return "";
}
async function runHandoff(input) {
  await refresh(input);
}

// src/cli.ts
async function readStdin() {
  if (process.stdin.isTTY) {
    return "";
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}
async function dispatch(cmd, input) {
  switch (cmd) {
    case "stop":
      await runStop(input);
      return "";
    case "precompact":
      return runPreCompact(input);
    case "sessionstart":
      return runSessionStart(input);
    case "handoff":
      await runHandoff(input);
      return "";
    default:
      return "";
  }
}
async function main() {
  const raw = await readStdin();
  let parsed = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
  }
  const input = {
    transcript_path: typeof parsed["transcript_path"] === "string" ? parsed["transcript_path"] : void 0,
    cwd: typeof parsed["cwd"] === "string" ? parsed["cwd"] : process.cwd(),
    source: typeof parsed["source"] === "string" ? parsed["source"] : void 0,
    trigger: typeof parsed["trigger"] === "string" ? parsed["trigger"] : void 0
  };
  const cmd = process.argv[2] ?? "";
  let output = "";
  try {
    output = await dispatch(cmd, input);
  } catch (err) {
    console.error("[relay] hook error:", err);
  }
  if (output) {
    process.stdout.write(output + "\n");
  }
  process.exit(0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
export {
  dispatch
};
