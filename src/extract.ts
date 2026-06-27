import type { TranscriptEvent, Facts, FileTouch, ChangeRecord, CommandRecord, Todo } from './types.js'
import { redactSecrets } from './redact.js'

const CAP_FILES = 50
const CAP_CHANGES = 30
const CAP_COMMANDS = 40
const CAP_ERRORS = 20
const CAP_CONSTRAINTS = 20

/**
 * Pattern that matches explicit user constraint / preference keywords.
 * Covers the standard imperatives (always/never/must/don’t/do not/prefer)
 * plus common alternatives (avoid, ensure, make sure, should not, shall not, require).
 * The apostrophe character class handles both ASCII (‘) and the Unicode
 * right single quotation mark (U+2019) used by smart-quote keyboards.
 */
const CONSTRAINT_PATTERN =
  /\b(always|never|don[‘’]t|do not|prefer|must|avoid|ensure|make sure|should not|shall not|require)\b/i

/**
 * Pattern that matches the start of an actionable / imperative user message.
 * A nextStep candidate must begin with (optional now/please prefix +) a common
 * action verb. This filters out acknowledgements and chatter such as
 * "ok thanks, looks good" or "sounds great, moving on" that happen to cross
 * the word-count threshold but are not actual directives.
 */
const NEXT_STEP_DIRECTIVE_PATTERN =
  /^\s*(now\s+|please\s+)*(add|fix|update|change|remove|delete|refactor|implement|create|write|build|run|check|test|deploy|configure|install|make|use|enable|disable|generate|define|extract|replace|convert|handle|validate|clean|reset|push|pull|fetch|commit|start|stop|debug|format|document|move|rename|find|get|set)\b/i

function emptyFacts(): Facts {
  return {
    files: [],
    changes: [],
    commands: [],
    errors: [],
    todos: [],
    constraints: [],
    turnCount: 0,
  }
}

function classifyCommand(cmd: string): CommandRecord['kind'] {
  if (/test|vitest|pytest|jest/.test(cmd)) return 'test'
  if (/build|tsc|compile/.test(cmd)) return 'build'
  if (/\b(npm i|install|pip install|yarn add)\b/.test(cmd)) return 'install'
  if (/^\s*git\b/.test(cmd)) return 'vcs'
  return 'other'
}

function trunc(s: string, n: number): string {
  if (s.length <= n) return s
  return s.slice(0, n) + '...'
}

function capArr<T>(arr: T[], cap: number): T[] {
  if (arr.length <= cap) return arr
  return arr.slice(arr.length - cap)
}

export function extractFacts(events: TranscriptEvent[], prev?: Facts): Facts {
  const facts: Facts = prev
    ? {
        files: [...prev.files],
        changes: [...prev.changes],
        commands: [...prev.commands],
        errors: [...prev.errors],
        todos: [...prev.todos],
        constraints: [...prev.constraints],
        turnCount: prev.turnCount,
        goal: prev.goal,
        nextStep: prev.nextStep,
      }
    : emptyFacts()

  let runningOrder = facts.files.length + facts.changes.length

  // Correlate tool_result back to its tool_use by id, so a command's failure
  // and error text are read from its own result rather than whatever event
  // happens to be next (parallel tool calls break adjacency).
  const resultByToolUse = new Map<string, boolean>()
  const resultTextByToolUse = new Map<string, string>()
  for (const ev of events) {
    if (ev.kind === 'tool_result' && ev.toolUseId) {
      resultByToolUse.set(ev.toolUseId, !!ev.isError)
      if (ev.isError && ev.result) {
        resultTextByToolUse.set(ev.toolUseId, ev.result)
      }
    }
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!
    const next = events[i + 1]

    if (ev.kind === 'tool_use') {
      const tool = ev.tool ?? ''
      const input = ev.input ?? {}

      if (tool === 'Edit' || tool === 'Write' || tool === 'Read') {
        const filePath = typeof input['file_path'] === 'string' ? input['file_path'] : ''
        if (filePath) {
          const existing = facts.files.find(f => f.path === filePath)
          if (existing) {
            existing.ops.push(tool)
          } else {
            facts.files.push({ path: filePath, ops: [tool], order: runningOrder++ })
          }
        }

        if (tool === 'Edit') {
          const oldString = typeof input['old_string'] === 'string' ? input['old_string'] : ''
          const newString = typeof input['new_string'] === 'string' ? input['new_string'] : ''
          facts.changes.push({
            file: filePath,
            anchor: trunc(redactSecrets(oldString), 40),
            change: trunc(redactSecrets(newString), 120),
          })
        } else if (tool === 'Write') {
          const content = typeof input['content'] === 'string'
            ? input['content']
            : typeof input['file_text'] === 'string'
              ? input['file_text']
              : ''
          facts.changes.push({
            file: filePath,
            anchor: '(new file)',
            change: trunc(redactSecrets(content), 120),
          })
        }
      } else if (tool === 'Bash') {
        const rawCmd = typeof input['command'] === 'string' ? input['command'] : ''
        const cmd = redactSecrets(rawCmd)
        // Prefer id-based correlation; fall back to adjacency for transcripts
        // without tool block ids, then to false if there is no result yet.
        const failed = ev.id && resultByToolUse.has(ev.id)
          ? resultByToolUse.get(ev.id)!
          : !!(next && next.kind === 'tool_result' && next.isError)

        // Capture error output for failed commands so the brief can tell the
        // next session exactly what went wrong (not just that it failed).
        let error: string | undefined
        if (failed) {
          let rawError = ''
          if (ev.id && resultTextByToolUse.has(ev.id)) {
            rawError = resultTextByToolUse.get(ev.id)!
          } else if (next?.kind === 'tool_result' && next.isError) {
            rawError = next.result ?? ''
          }
          if (rawError) {
            error = trunc(redactSecrets(rawError), 200)
          }
        }

        facts.commands.push({ cmd, kind: classifyCommand(cmd), failed, ...(error !== undefined ? { error } : {}) })
      } else if (tool === 'TodoWrite') {
        const rawTodos = Array.isArray(input['todos']) ? input['todos'] : []
        const todos: Todo[] = rawTodos.map((t: unknown) => {
          const item = t as Record<string, unknown>
          return {
            content: typeof item['content'] === 'string' ? item['content'] : String(item['content'] ?? ''),
            status: typeof item['status'] === 'string' ? item['status'] : 'pending',
          }
        })
        facts.todos = todos
      }
    } else if (ev.kind === 'tool_result') {
      if (ev.isError) {
        const errText = trunc(redactSecrets(ev.result ?? ''), 160)
        // Only record non-empty error text; an undefined/empty result field
        // (e.g. a tool_result block with no content) adds no signal.
        if (errText) {
          facts.errors.push(errText)
        }
      }
    } else if (ev.kind === 'user') {
      const text = ev.text ?? ''

      // Track whether goal existed before processing this message so we can
      // detect when this message is the one that establishes it.
      const goalAlreadySet = !!facts.goal

      // Extract the session goal from the first substantial user message.
      // A message with >=15 words is treated as a real task statement;
      // shorter messages are greetings or clarifications and are skipped.
      // The goal is never overwritten once set so that the opening task
      // statement is not replaced by later instructions.
      if (!facts.goal) {
        const words = text.trim().split(/\s+/)
        if (words.length >= 15) {
          facts.goal = redactSecrets(text.trim().slice(0, 300))
        }
      }

      // True only for the single message that established facts.goal.
      const thisMessageSetGoal = !goalAlreadySet && !!facts.goal

      // Track the most recent substantial user directive.
      // A message qualifies as a nextStep if it has >=6 words AND starts with
      // (or is prefixed by now/please +) a recognised action verb. This guards
      // against short acknowledgements and chatter (e.g. "ok thanks, looks good")
      // while still capturing compact imperatives like "Now add a rate-limit guard".
      const allWords = text.trim().split(/\s+/)
      if (allWords.length >= 6 && NEXT_STEP_DIRECTIVE_PATTERN.test(text.trim())) {
        facts.nextStep = redactSecrets(text.trim().slice(0, 300))
      }

      // Extract explicit hard constraints the user stated.
      // Deduplicates by case-insensitive exact match to avoid accumulating
      // the same constraint from repeated user messages.
      // The goal-setting message is skipped: it is a task statement, not a
      // standing rule, and keyword overlap (e.g. "make sure") would produce
      // false constraints.
      if (!thisMessageSetGoal && CONSTRAINT_PATTERN.test(text)) {
        const sentences = text.split(/(?<=[.!?])\s+|(?<=\n)/)
        for (const sentence of sentences) {
          if (CONSTRAINT_PATTERN.test(sentence)) {
            const clean = redactSecrets(sentence.trim())
            if (clean && !facts.constraints.some(c => c.toLowerCase() === clean.toLowerCase())) {
              facts.constraints.push(clean)
            }
          }
        }
      }
    } else if (ev.kind === 'assistant') {
      facts.turnCount++
    }
  }

  // Apply caps
  facts.files = capArr(facts.files, CAP_FILES)
  facts.changes = capArr(facts.changes, CAP_CHANGES)
  facts.commands = capArr(facts.commands, CAP_COMMANDS)
  facts.errors = capArr(facts.errors, CAP_ERRORS)
  facts.constraints = capArr(facts.constraints, CAP_CONSTRAINTS)

  return facts
}
