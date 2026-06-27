import { relayPaths, readJson, writeJson, readText, writeText, ensureRelayDir } from './state.js'
import { readNewEvents } from './transcript.js'
import { extractFacts } from './extract.js'
import { readJournal } from './journal.js'
import { assembleBrief } from './assemble.js'
import { redactSecrets } from './redact.js'
import type { RelayState, Facts, TranscriptEvent } from './types.js'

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

  // Make sure .relay (and its .gitignore) exist before anything is written.
  await ensureRelayDir(cwd)

  // Load state, default to empty
  const state: RelayState = (await readJson<RelayState>(paths.state)) ?? {
    lastOffset: 0,
    lastSummary: '',
    updatedAt: '',
    transcriptPath: '',
  }

  // The offset is only meaningful for the transcript it was taken against.
  // If the path is new or different, the stored offset is stale -> read from 0.
  const samePath =
    transcript_path !== undefined && state.transcriptPath === transcript_path
  const fromOffset = samePath ? state.lastOffset : 0
  let newOffset = fromOffset

  // Incrementally read new events from transcript if provided
  let newEvents: TranscriptEvent[] = []
  if (transcript_path) {
    try {
      const result = await readNewEvents(transcript_path, fromOffset)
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

  // Read journal and redact secrets before they reach brief.md on disk.
  // The journal is written directly by the model so we cannot guarantee it
  // was sanitised at write time; redact on every read path.
  const journal = redactSecrets(await readJournal(cwd))

  // Assemble and persist brief
  const brief = assembleBrief(facts, journal, state.lastSummary)
  await writeText(paths.brief, brief)

  // Persist updated state, keyed to the transcript the offset belongs to.
  const updatedState: RelayState = {
    lastOffset: newOffset,
    lastSummary: state.lastSummary,
    updatedAt: new Date().toISOString(),
    transcriptPath: transcript_path ?? state.transcriptPath ?? '',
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
