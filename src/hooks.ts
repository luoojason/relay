import { relayPaths, readJson, writeJson, readText, writeText } from './state.js'
import { readNewEvents } from './transcript.js'
import { extractFacts } from './extract.js'
import { readJournal } from './journal.js'
import { assembleBrief } from './assemble.js'
import type { RelayState, Facts } from './types.js'

export interface HookInput {
  transcript_path?: string
  cwd: string
  source?: string
  trigger?: string
}

export const STANDING_INSTRUCTION: string =
  'relay: as you work, append one concise line per real decision to .relay/journal.md (what changed and why). Record rationale, do not summarize.'

export async function refresh(input: HookInput): Promise<void> {
  const { cwd, transcript_path } = input
  const paths = relayPaths(cwd)

  // Load state, default to empty
  const state: RelayState = (await readJson<RelayState>(paths.state)) ?? {
    lastOffset: 0,
    lastSummary: '',
    updatedAt: '',
  }

  let newOffset = state.lastOffset

  // Incrementally read new events from transcript if provided
  let newEvents: import('./types.js').TranscriptEvent[] = []
  if (transcript_path) {
    try {
      const result = await readNewEvents(transcript_path, state.lastOffset)
      newEvents = result.events
      newOffset = result.newOffset
    } catch {
      // Guard: missing transcript is not fatal
    }
  }

  // Load prior facts
  const priorFacts = (await readJson<Facts>(paths.facts)) ?? undefined

  // Extract and persist updated facts
  const facts = extractFacts(newEvents, priorFacts)
  await writeJson(paths.facts, facts)

  // Read journal
  const journal = await readJournal(cwd)

  // Assemble and persist brief
  const brief = assembleBrief(facts, journal, state.lastSummary)
  await writeText(paths.brief, brief)

  // Persist updated state
  const updatedState: RelayState = {
    lastOffset: newOffset,
    lastSummary: state.lastSummary,
    updatedAt: new Date().toISOString(),
  }
  await writeJson(paths.state, updatedState)
}

export async function runStop(input: HookInput): Promise<void> {
  await refresh(input)
}

export async function runPreCompact(input: HookInput): Promise<string> {
  await refresh(input)
  return ''
}

export async function runSessionStart(input: HookInput): Promise<string> {
  const { source, cwd } = input

  if (source === 'clear' || source === 'compact' || source === 'resume') {
    const paths = relayPaths(cwd)
    const brief = await readText(paths.brief)
    if (brief.trim()) {
      return JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: brief + '\n\n' + STANDING_INSTRUCTION,
        },
      })
    }
    return ''
  }

  // startup or any other source: no injection
  return ''
}

export async function runHandoff(input: HookInput): Promise<void> {
  await refresh(input)
}
