#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { runStop, runPreCompact, runSessionStart, runHandoff } from './hooks.js'
import type { HookInput } from './hooks.js'

export type { HookInput }

async function readStdin(): Promise<string> {
  // If stdin is a TTY or not readable, return empty string
  if (process.stdin.isTTY) {
    return ''
  }
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.on('error', reject)
  })
}

export async function dispatch(cmd: string, input: HookInput): Promise<string> {
  switch (cmd) {
    case 'stop':
      await runStop(input)
      return ''
    case 'precompact':
      return runPreCompact(input)
    case 'sessionstart':
      return runSessionStart(input)
    case 'handoff':
      await runHandoff(input)
      return ''
    default:
      return ''
  }
}

async function main(): Promise<void> {
  const raw = await readStdin()
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    // On parse fail use {}
  }

  const input: HookInput = {
    transcript_path: typeof parsed['transcript_path'] === 'string' ? parsed['transcript_path'] : undefined,
    cwd: typeof parsed['cwd'] === 'string' ? parsed['cwd'] : process.cwd(),
    source: typeof parsed['source'] === 'string' ? parsed['source'] : undefined,
    trigger: typeof parsed['trigger'] === 'string' ? parsed['trigger'] : undefined,
  }

  const cmd = process.argv[2] ?? ''

  let output = ''
  try {
    output = await dispatch(cmd, input)
  } catch (err) {
    console.error('[relay] hook error:', err)
  }

  if (output) {
    process.stdout.write(output + '\n')
  }

  process.exit(0)
}

// Only run main when executed directly, not when imported by tests
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
