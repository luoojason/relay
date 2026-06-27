import type { Facts, ChangeRecord } from './types.js'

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

/**
 * Deduplicate changes by file path, keeping only the most recent ChangeRecord
 * per file while preserving relative order of last occurrences.
 *
 * Without this, a file edited 10 times generates 10 identical-file entries in
 * the brief, crowding out other files. The deduplicated list shows the latest
 * change to each file — the information most useful in a new session.
 */
export function deduplicateChangesByFile(changes: ChangeRecord[]): ChangeRecord[] {
  // Walk backwards: first encounter of each path from the end is the most recent.
  const seen = new Set<string>()
  const result: ChangeRecord[] = []
  for (let i = changes.length - 1; i >= 0; i--) {
    const c = changes[i]!
    if (!seen.has(c.file)) {
      seen.add(c.file)
      result.unshift(c)
    }
  }
  return result
}

export function assembleBrief(
  facts: Facts,
  journal: string,
  lastSummary: string,
  opts?: AssembleOpts
): string {
  const budget = opts?.tokenBudget ?? 3000

  // Extract goal from facts (preferred, extracted from first long user turn)
  // or fall back to the first line of lastSummary for backward compat.
  const summaryLines = lastSummary.trim().split('\n').filter(l => l.trim())
  const goalText = facts.goal ?? summaryLines[0] ?? ''

  // nextStep: shown as a "Latest directive" annotation when it differs from the
  // session goal, so the new session can see both the original objective AND the
  // most recent task the user has asked for.
  const nextStepText =
    facts.nextStep && facts.nextStep !== facts.goal ? facts.nextStep : ''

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

  // Recent changes: deduplicated by file (most recent change per file wins) then
  // capped.  Without dedup a file edited many times dominates the section,
  // hiding other files from the incoming session.
  const deduped = deduplicateChangesByFile(facts.changes)
  const recentChanges = deduped.slice(-SECTION_CAP_CHANGES)
  const changesBody = recentChanges.length
    ? recentChanges.map(c => `- **${c.file}**: \`${c.anchor}\` -> \`${c.change}\``).join('\n')
    : '_none_'

  // Decisions from journal + rest of summary
  const decisionsFromSummary = summaryLines.slice(1).join('\n')
  const decisionsBody = [journalLines, decisionsFromSummary].filter(Boolean).join('\n') || '_none_'

  // Gotchas: errors + user constraints
  const gotchasLines = [
    ...facts.errors.map(e => `- ${e}`),
    ...facts.constraints.map(c => `- ${c}`),
  ]
  const gotchasBody = gotchasLines.length ? gotchasLines.join('\n') : '_none_'

  // Commands (most recent only). Failed commands include their error output so
  // the next session knows exactly what broke, not just that it failed.
  const recentCommands = facts.commands.slice(-SECTION_CAP_COMMANDS)
  const commandsBody = recentCommands.length
    ? recentCommands.map(c => {
        let line = `- \`${c.cmd}\` [${c.kind}]`
        if (c.failed) {
          line += c.error ? ` FAILED: ${c.error}` : ' FAILED'
        }
        return line
      }).join('\n')
    : '_none_'

  // Build Goal body: the session-level objective plus, when present, the most
  // recent user directive (if it differs from the original goal).
  const goalBody = goalText
    ? nextStepText
      ? `${goalText}\n\n**Latest directive:** ${nextStepText}`
      : goalText
    : nextStepText
      ? nextStepText
      : '_not yet defined_'

  // Sections in order
  const sections: Array<[string, string]> = [
    ['Goal', goalBody],
    ['Current task', currentTaskBody],
    ['Files in play', filesBody],
    ['Recent changes', changesBody],
    ['Decisions', decisionsBody],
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

    // Compute reserve for all later protected sections regardless of whether
    // the current section is itself protected. Without this, a large Decisions
    // block can consume the entire remaining budget and starve Gotchas/Commands
    // even though those are also marked protected.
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
