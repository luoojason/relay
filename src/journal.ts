import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { relayPaths, readText } from './state.js'

export async function readJournal(cwd: string): Promise<string> {
  const { journal } = relayPaths(cwd)
  return readText(journal)
}

export async function appendJournal(cwd: string, line: string): Promise<void> {
  // Read current content to check for consecutive dedup (best-effort; a tiny
  // window exists where two concurrent callers both pass the dedup check for
  // an identical line, but that is far less harmful than the old
  // read-modify-write that silently dropped one of two concurrent distinct
  // entries when the last writer's full overwrite stomped the first writer's).
  const existing = await readJournal(cwd)

  // Find last non-empty line to check for deduplication
  const lines = existing.split('\n')
  let lastNonEmpty = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (l) {
      lastNonEmpty = l
      break
    }
  }

  const formatted = `- ${line}`
  if (lastNonEmpty === formatted) {
    return
  }

  const { journal } = relayPaths(cwd)
  // Ensure the .relay directory exists before appending.
  await mkdir(dirname(journal), { recursive: true })
  // appendFile uses O_APPEND internally, making each write atomic at the OS
  // level. Two concurrent hook processes (e.g. Stop firing while PreCompact
  // is mid-write) each atomically append their own line; neither overwrites
  // the other's entry.
  await appendFile(journal, formatted + '\n', 'utf8')
}
