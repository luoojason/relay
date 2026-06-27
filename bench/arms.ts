import { parseEvents } from '../src/transcript.js'
import { extractFacts } from '../src/extract.js'
import { assembleBrief } from '../src/assemble.js'
import type { TranscriptEvent } from '../src/types.js'
import type { Arm, ModelFn } from './types.js'

function renderEvent(ev: TranscriptEvent): string {
  switch (ev.kind) {
    case 'user':
      return `User: ${ev.text ?? ''}`
    case 'assistant':
      return `Assistant: ${ev.text ?? ''}`
    case 'tool_use': {
      const input = JSON.stringify(ev.input ?? {})
      return `Tool call: ${ev.tool ?? ''} ${input}`
    }
    case 'tool_result': {
      const tag = ev.isError ? 'Tool result (error)' : 'Tool result'
      return `${tag}: ${ev.result ?? ''}`
    }
    default:
      return ev.text ?? ''
  }
}

export function renderTranscript(jsonl: string): string {
  const events = parseEvents(jsonl)
  return events.map(renderEvent).filter((l) => l.trim().length > 0).join('\n')
}

const SUMMARIZE_PROMPT =
  'Summarize this coding session so another engineer can continue:\n'

// Prompt used to derive a journal from the transcript. The journal is what the
// model writes live to .relay/journal.md (via STANDING_INSTRUCTION). In
// production hooks.ts calls assembleBrief(facts, journal, lastSummary) where
// journal comes from reading .relay/journal.md. The benchmark relay arm must
// replicate that by deriving the journal from the transcript via the same
// model, so the Decisions section is non-empty and relay fidelity is not
// systematically underestimated (Bug 1 / FAIRNESS fix).
export const JOURNAL_PROMPT =
  'List the key technical decisions made in this session as bullet points' +
  ' (one per line, format "- <decision>: <reason>"). Only real choices, not summaries:\n'

export async function buildArmContext(
  arm: Arm,
  jsonl: string,
  model: ModelFn
): Promise<string> {
  if (arm === 'ceiling') {
    return renderTranscript(jsonl)
  }
  if (arm === 'compact') {
    return model(SUMMARIZE_PROMPT + renderTranscript(jsonl))
  }
  // relay: extract facts AND generate a journal that mirrors what the model
  // would have appended to .relay/journal.md during the real session. In
  // production, hooks.ts assembles the brief with both; passing '' here
  // systematically empties the Decisions section and underestimates relay's
  // fidelity. We derive the journal from the transcript via the model so the
  // benchmark arm reflects the real production brief structure.
  const facts = extractFacts(parseEvents(jsonl))
  const transcript = renderTranscript(jsonl)
  const journal = await model(JOURNAL_PROMPT + transcript)
  return assembleBrief(facts, journal, '')
}
