import type { Facts } from './types.js'

export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4)
}

interface AssembleOpts {
  tokenBudget?: number
}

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

  // Files in play
  const filesBody = facts.files.length
    ? facts.files.map(f => `- ${f.path} (${f.ops.join(', ')})`).join('\n')
    : '_none_'

  // Recent changes
  const changesBody = facts.changes.length
    ? facts.changes.map(c => `- **${c.file}**: \`${c.anchor}\` -> \`${c.change}\``).join('\n')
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

  // Commands
  const commandsBody = facts.commands.length
    ? facts.commands.map(c => `- \`${c.cmd}\` [${c.kind}]${c.failed ? ' FAILED' : ''}`).join('\n')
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

  let result = ''
  for (const [header, body] of sections) {
    const section = buildSection(header, body)
    if (estimateTokens(result + section) > budget) {
      result += '\n_(brief truncated to fit budget)_'
      return result
    }
    result += section
  }

  return result
}
