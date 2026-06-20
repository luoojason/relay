import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export function relayPaths(cwd: string): {
  dir: string
  facts: string
  journal: string
  brief: string
  state: string
} {
  const dir = join(cwd, '.relay')
  return {
    dir,
    facts: join(dir, 'facts.json'),
    journal: join(dir, 'journal.md'),
    brief: join(dir, 'brief.md'),
    state: join(dir, 'state.json'),
  }
}

export async function readJson<T>(path: string): Promise<T | null> {
  try {
    const text = await readFile(path, 'utf8')
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export async function writeJson(path: string, obj: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(obj, null, 2), 'utf8')
}

export async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return ''
    }
    throw err
  }
}

export async function writeText(path: string, s: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, s, 'utf8')
}

export async function ensureRelayDir(cwd: string): Promise<void> {
  const { dir } = relayPaths(cwd)
  await mkdir(dir, { recursive: true })

  // Drop a .gitignore so a consumer repo never commits .relay contents.
  const gitignore = join(dir, '.gitignore')
  try {
    await access(gitignore)
  } catch {
    await writeFile(gitignore, '*\n', 'utf8')
  }
}
