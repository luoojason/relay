import type { TranscriptEvent, Facts, FileTouch, ChangeRecord, CommandRecord, Todo } from './types.js'
import { redactSecrets } from './redact.js'

const CAP_FILES = 50
const CAP_CHANGES = 30
const CAP_COMMANDS = 40
const CAP_ERRORS = 20
const CAP_CONSTRAINTS = 20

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
        branch: prev.branch,
        cwd: prev.cwd,
        goal: prev.goal,
      }
    : emptyFacts()

  let runningOrder = facts.files.length + facts.changes.length

  // Correlate tool_result back to its tool_use by id, so a command's failure
  // is read from its own result rather than whatever event happens to be next
  // (parallel tool calls break adjacency).
  const resultByToolUse = new Map<string, boolean>()
  for (const ev of events) {
    if (ev.kind === 'tool_result' && ev.toolUseId) {
      resultByToolUse.set(ev.toolUseId, !!ev.isError)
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
        facts.commands.push({ cmd, kind: classifyCommand(cmd), failed })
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
        facts.errors.push(trunc(redactSecrets(ev.result ?? ''), 160))
      }
    } else if (ev.kind === 'user') {
      const text = ev.text ?? ''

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

      if (/\b(always|never|don't|do not|prefer|must)\b/i.test(text)) {
        // Push each matching sentence
        const sentences = text.split(/(?<=[.!?])\s+|(?<=\n)/)
        for (const sentence of sentences) {
          if (/\b(always|never|don't|do not|prefer|must)\b/i.test(sentence)) {
            facts.constraints.push(redactSecrets(sentence.trim()))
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
