import { relayPaths, readText, writeText } from './state.js'

export async function readJournal(cwd: string): Promise<string> {
  const { journal } = relayPaths(cwd)
  return readText(journal)
}

export async function appendJournal(cwd: string, line: string): Promise<void> {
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
  await writeText(journal, existing + formatted + '\n')
}
