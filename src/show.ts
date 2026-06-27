import { access } from 'node:fs/promises'
import { relayPaths, readJson, readText } from './state.js'
import { readJournal } from './journal.js'
import { estimateTokens } from './assemble.js'
import type { Facts } from './types.js'

export interface ShowResult {
  relayDir: string
  hasFacts: boolean
  goal: string | null
  fileTouchCount: number
  filesWithChanges: Array<{ path: string; touchCount: number; changeCount: number }>
  recentCommands: Array<{ cmd: string; kind: string; failed: boolean; error?: string }>
  recentErrors: string[]
  constraints: string[]
  journalEntries: string[]
  briefChars: number
  briefTokens: number
}

/**
 * Run the `relay show` / `relay doctor` command.
 *
 * @param cwd    Project root whose .relay/ directory will be inspected.
 * @param opts   format: 'text' (default, human-readable) | 'json' (machine-readable)
 */
export async function runShow(
  cwd: string,
  opts: { format?: 'text' | 'json' } = {}
): Promise<string> {
  const format = opts.format ?? 'text'
  const paths = relayPaths(cwd)

  // Check whether the .relay directory exists at all.
  let dirExists = true
  try {
    await access(paths.dir)
  } catch {
    dirExists = false
  }

  if (!dirExists) {
    if (format === 'json') {
      return JSON.stringify({ relayDir: paths.dir, hasFacts: false, reason: 'no relay state yet' }, null, 2)
    }
    return `No relay state yet at ${paths.dir}\nRun a relay hook (Stop / PreCompact) to capture state.`
  }

  const facts = await readJson<Facts>(paths.facts)
  const journal = await readJournal(cwd)
  const brief = await readText(paths.brief)

  if (!facts) {
    if (format === 'json') {
      return JSON.stringify({ relayDir: paths.dir, hasFacts: false, reason: 'facts.json missing or empty' }, null, 2)
    }
    return `Relay directory exists at ${paths.dir} but no facts have been captured yet.`
  }

  // Build per-file change counts by scanning facts.changes.
  const changesByFile = new Map<string, number>()
  for (const c of facts.changes) {
    changesByFile.set(c.file, (changesByFile.get(c.file) ?? 0) + 1)
  }
  const filesWithChanges = facts.files.map(f => ({
    path: f.path,
    touchCount: f.ops.length,
    changeCount: changesByFile.get(f.path) ?? 0,
  }))

  // Extract journal lines (already markdown list items like "- reason").
  const journalEntries = journal
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)

  const result: ShowResult = {
    relayDir: paths.dir,
    hasFacts: true,
    goal: facts.goal ?? null,
    fileTouchCount: facts.files.length,
    filesWithChanges,
    recentCommands: facts.commands.slice(-8),
    recentErrors: facts.errors.slice(-5),
    constraints: facts.constraints,
    journalEntries,
    briefChars: brief.length,
    briefTokens: estimateTokens(brief),
  }

  if (format === 'json') {
    return JSON.stringify(result, null, 2)
  }

  return renderText(result)
}

function renderText(r: ShowResult): string {
  const lines: string[] = []

  lines.push(`relay state: ${r.relayDir}`)
  lines.push('')

  lines.push(`Goal: ${r.goal ?? '(not yet defined)'}`)
  lines.push('')

  lines.push(`Files touched: ${r.fileTouchCount}`)
  if (r.filesWithChanges.length) {
    for (const f of r.filesWithChanges) {
      lines.push(`  ${f.path}  (${f.touchCount} ops, ${f.changeCount} changes)`)
    }
  } else {
    lines.push('  (none)')
  }
  lines.push('')

  const journalCount = r.journalEntries.length
  lines.push(`Journal (${journalCount} ${journalCount === 1 ? 'entry' : 'entries'}):`)
  if (journalCount) {
    for (const e of r.journalEntries) {
      lines.push(`  ${e}`)
    }
  } else {
    lines.push('  (none)')
  }
  lines.push('')

  if (r.constraints.length) {
    lines.push(`Constraints (${r.constraints.length}):`)
    for (const c of r.constraints) {
      lines.push(`  ${c}`)
    }
    lines.push('')
  }

  if (r.recentErrors.length) {
    lines.push(`Recent errors (${r.recentErrors.length}):`)
    for (const e of r.recentErrors) {
      lines.push(`  ${e}`)
    }
    lines.push('')
  }

  const cmdCount = r.recentCommands.length
  lines.push(`Recent commands (last ${cmdCount}):`)
  if (cmdCount) {
    for (const c of r.recentCommands) {
      let failedSuffix = ''
      if (c.failed) {
        if (c.error) {
          // Show first line of the error, capped at 120 chars
          const firstLine = c.error.split('\n')[0] ?? c.error
          const detail = firstLine.length > 120 ? firstLine.slice(0, 120) + '...' : firstLine
          failedSuffix = ` FAILED: ${detail}`
        } else {
          failedSuffix = ' FAILED'
        }
      }
      lines.push(`  ${c.cmd}  [${c.kind}]${failedSuffix}`)
    }
  } else {
    lines.push('  (none)')
  }
  lines.push('')

  lines.push(`Brief: ${r.briefChars} chars / ${r.briefTokens} tokens`)

  return lines.join('\n')
}
