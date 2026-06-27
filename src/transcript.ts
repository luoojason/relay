import { open, stat } from 'node:fs/promises'
import type { TranscriptEvent } from './types.js'

interface RawBlock {
  type?: string
  name?: string
  input?: Record<string, unknown>
  content?: unknown
  is_error?: boolean
  text?: string
  id?: string
  tool_use_id?: string
}

interface RawMessage {
  type?: string
  content?: unknown
}

interface RawRecord {
  type?: string
  message?: RawMessage
}

function blocksFromContent(content: unknown): RawBlock[] {
  if (typeof content === 'string') {
    return [{ type: 'text', text: content }]
  }
  if (Array.isArray(content)) {
    return content as RawBlock[]
  }
  return []
}

function stringifyContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (content == null) return ''
  // tool_result content is sometimes an array of typed blocks from the Claude API.
  // Extract text blocks rather than JSON.stringify-ing the whole structure so the
  // captured error/output text is human-readable in the brief.
  if (Array.isArray(content)) {
    return (content as unknown[])
      .map((block) => {
        if (typeof block === 'string') return block
        const b = block as Record<string, unknown>
        return typeof b['text'] === 'string' ? b['text'] : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return JSON.stringify(content)
}

function parseRecord(raw: RawRecord): TranscriptEvent[] {
  const topKind = raw.type === 'user' ? 'user' : raw.type === 'assistant' ? 'assistant' : null
  if (!topKind) return []

  const content = raw.message?.content
  const blocks = blocksFromContent(content)

  const events: TranscriptEvent[] = []

  for (const block of blocks) {
    if (block.type === 'thinking') {
      // Skip internal model reasoning blocks; they are not user-visible events
      // and must not be treated as assistant text (which would inflate turnCount).
      continue
    }

    if (block.type === 'tool_use') {
      events.push({
        kind: 'tool_use',
        tool: block.name ?? '',
        input: block.input ?? {},
        id: block.id,
      })
    } else if (block.type === 'tool_result') {
      events.push({
        kind: 'tool_result',
        result: stringifyContent(block.content),
        isError: !!block.is_error,
        toolUseId: block.tool_use_id,
      })
    } else {
      // text or string content
      const text = block.text ?? ''
      events.push({ kind: topKind, text })
    }
  }

  return events
}

export function parseEvents(jsonl: string): TranscriptEvent[] {
  const events: TranscriptEvent[] = []
  for (const line of jsonl.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const raw = JSON.parse(trimmed) as RawRecord
      events.push(...parseRecord(raw))
    } catch {
      // skip garbled lines
    }
  }
  return events
}

export async function readNewEvents(
  path: string,
  fromOffset: number
): Promise<{ events: TranscriptEvent[]; newOffset: number }> {
  let size: number
  try {
    const info = await stat(path)
    size = info.size
  } catch {
    return { events: [], newOffset: fromOffset }
  }

  if (fromOffset >= size) {
    return { events: [], newOffset: fromOffset }
  }

  // Read only the new bytes [fromOffset, size) instead of the whole file.
  const len = size - fromOffset
  const buf = Buffer.alloc(len)
  const fh = await open(path, 'r')
  try {
    await fh.read(buf, 0, len, fromOffset)
  } finally {
    await fh.close()
  }
  const text = buf.toString('utf8')

  // Only parse complete lines (ending with newline). fromOffset always lands
  // on a byte boundary (the byte after a prior newline), so decoding is safe.
  const lastNewline = text.lastIndexOf('\n')
  const complete = lastNewline === -1 ? '' : text.slice(0, lastNewline + 1)
  const consumed = fromOffset + Buffer.byteLength(complete, 'utf8')

  const events = parseEvents(complete)
  return { events, newOffset: consumed }
}
