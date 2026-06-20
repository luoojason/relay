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
  // relay
  return assembleBrief(extractFacts(parseEvents(jsonl)), '', '')
}
