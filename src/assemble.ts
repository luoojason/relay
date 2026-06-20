import type { Facts } from './types.js'

export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4)
}

interface AssembleOpts {
  tokenBudget?: number
}

// Per-section recency caps applied before the global token budget, so the
// high-volume deterministic sections cannot crowd everything else out.
const SECTION_CAP_FILES = 15
const SECTION_CAP_CHANGES = 10
const SECTION_CAP_COMMANDS = 12

// These sections carry the highest-signal context and must not be the first
// dropped under truncation; budget is reserved for them ahead of the large
// Files / Recent changes dumps.
const PROTECTED = new Set(['Decisions', 'Gotchas', 'Commands'])

function buildSection(header: string, body: string): string {
  return `## ${header}\n${body}\n`
}

export function assembleBrief(
  facts: Facts,
  journal: string,
  lastSummary: string,
  opts?: AssembleOpts
): string {
  const budget = opts?.tokenBudget ?? 3000

  // Extract goal from lastSummary (first sentence or whole thing)
  const summaryLines = lastSummary.trim().split('\n').filter(l => l.trim())
  const goalText = summaryLines[0] ?? ''

  // Journal lines for Decisions
  const journalLines = journal
    .split('\n')
    .filter(l => l.trim())
    .join('\n')

  // Current task: pending todos
  const pendingTodos = facts.todos
    .filter(t => t.status !== 'done' && t.status !== 'completed')
    .map(t => `- [ ] ${t.content}`)
    .join('\n')
  const doneTodos = facts.todos
    .filter(t => t.status === 'done' || t.status === 'completed')
    .map(t => `- [x] ${t.content}`)
    .join('\n')
  const currentTaskBody = [pendingTodos, doneTodos].filter(Boolean).join('\n') || '_no active todos_'

  // Files in play (most recent only)
  const recentFiles = facts.files.slice(-SECTION_CAP_FILES)
  const filesBody = recentFiles.length
    ? recentFiles.map(f => `- ${f.path} (${f.ops.join(', ')})`).join('\n')
    : '_none_'

  // Recent changes (most recent only)
  const recentChanges = facts.changes.slice(-SECTION_CAP_CHANGES)
  const changesBody = recentChanges.length
    ? recentChanges.map(c => `- **${c.file}**: \`${c.anchor}\` -> \`${c.change}\``).join('\n')
    : '_none_'

  // Decisions from journal + rest of summary
  const decisionsFromSummary = summaryLines.slice(1).join('\n')
  const decisionsBody = [journalLines, decisionsFromSummary].filter(Boolean).join('\n') || '_none_'

  // Next steps: remaining todos as action items
  const nextStepsBody = facts.todos
    .filter(t => t.status !== 'done' && t.status !== 'completed')
    .map(t => `- ${t.content}`)
    .join('\n') || '_none_'

  // Gotchas: errors + user constraints
  const gotchasLines = [
    ...facts.errors.map(e => `- ${e}`),
    ...facts.constraints.map(c => `- ${c}`),
  ]
  const gotchasBody = gotchasLines.length ? gotchasLines.join('\n') : '_none_'

  // Commands (most recent only)
  const recentCommands = facts.commands.slice(-SECTION_CAP_COMMANDS)
  const commandsBody = recentCommands.length
    ? recentCommands.map(c => `- \`${c.cmd}\` [${c.kind}]${c.failed ? ' FAILED' : ''}`).join('\n')
    : '_none_'

  // Sections in order
  const sections: Array<[string, string]> = [
    ['Goal', goalText || '_not yet defined_'],
    ['Current task', currentTaskBody],
    ['Files in play', filesBody],
    ['Recent changes', changesBody],
    ['Decisions', decisionsBody],
    ['Next steps', nextStepsBody],
    ['Gotchas', gotchasBody],
    ['Commands', commandsBody],
  ]

  const rendered = sections.map(([header, body]) => {
    const text = buildSection(header, body)
    return { header, text, tokens: estimateTokens(text), isProtected: PROTECTED.has(header) }
  })

  let result = ''
  let truncated = false
  for (let i = 0; i < rendered.length; i++) {
    const sec = rendered[i]!
    if (sec.isProtected) {
      // Always keep a protected section when it still fits the remaining budget.
      if (estimateTokens(result + sec.text) <= budget) {
        result += sec.text
      } else {
        truncated = true
      }
      continue
    }
    // For non-protected sections, reserve room for any protected sections that
    // come later so the big dumps cannot starve them.
    let reserve = 0
    for (let j = i + 1; j < rendered.length; j++) {
      if (rendered[j]!.isProtected) reserve += rendered[j]!.tokens
    }
    if (estimateTokens(result + sec.text) + reserve <= budget) {
      result += sec.text
    } else {
      truncated = true
    }
  }

  if (truncated) {
    result += '\n_(brief truncated to fit budget)_'
  }

  return result
}
