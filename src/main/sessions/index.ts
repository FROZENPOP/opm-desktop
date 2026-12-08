import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { shell } from 'electron'
import type { SessionSummary } from '../../shared/ipc'

/** Pi's sessions directory: PI_CODING_AGENT_SESSION_DIR, else <PI_CODING_AGENT_DIR or ~/.pi/agent>/sessions. */
export function sessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_CODING_AGENT_SESSION_DIR) return resolve(env.PI_CODING_AGENT_SESSION_DIR)
  return join(env.PI_CODING_AGENT_DIR ? resolve(env.PI_CODING_AGENT_DIR) : join(homedir(), '.pi', 'agent'), 'sessions')
}

type Summary = Omit<SessionSummary, 'updatedAt'>
const cache = new Map<string, { mtime: number; size: number; summary: Summary | null }>()

function parse(line: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Text of a user message, the way Pi's /resume extracts it (string content, or its text blocks joined). */
function userText(entry: Record<string, unknown>): string | undefined {
  const m = entry.message as { role?: unknown; content?: unknown } | undefined
  if (entry.type !== 'message' || m?.role !== 'user') return undefined
  if (typeof m.content === 'string') return m.content
  if (!Array.isArray(m.content)) return undefined
  return m.content
    .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join(' ')
}

/** Header, latest session_info name and first user prompt. Lines that can't matter are not JSON-parsed. */
async function summarize(file: string): Promise<Summary | null> {
  let header: Summary | null = null
  let rest = ''
  const onLine = (line: string): boolean => {
    if (!line.trim()) return true
    if (!header) {
      const h = parse(line)
      if (h?.type !== 'session' || typeof h.id !== 'string' || typeof h.cwd !== 'string') return false
      header = { file, id: h.id, cwd: h.cwd }
      return true
    }
    if (line.includes('"session_info"')) {
      const e = parse(line)
      if (e?.type === 'session_info') header.name = typeof e.name === 'string' ? e.name.trim() || undefined : undefined
    } else if (!header.firstPrompt && line.includes('"user"')) {
      const e = parse(line)
      const text = e ? userText(e) : undefined
      const trimmed = text?.trim().replace(/\s+/g, ' ')
      if (trimmed) header.firstPrompt = trimmed.slice(0, 120)
    }
    return true
  }
  // ponytail: the name can be in any line, so the whole file is read; the path+mtime+size cache keeps repeat scans cheap.
  const stream = createReadStream(file, { encoding: 'utf8' })
  try {
    for await (const chunk of stream as AsyncIterable<string>) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      for (const l of lines) if (!onLine(l.replace(/\r$/, ''))) return null
    }
    if (!onLine(rest.replace(/\r$/, ''))) return null
  } catch {
    return null
  } finally {
    stream.destroy()
  }
  return header
}

/** Every session under `root` (one folder per cwd), newest first. A missing root is `[]`; a malformed file is skipped. */
export async function listSessions(root = sessionsRoot()): Promise<SessionSummary[]> {
  let dirs: string[]
  try {
    dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(root, d.name))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error(`Could not read the sessions folder ${root}: ${(e as Error).message}`, { cause: e })
  }
  const files = (
    await Promise.all(
      dirs.map(async (d) =>
        (await readdir(d, { withFileTypes: true }).catch(() => []))
          .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
          .map((f) => join(d, f.name))
      )
    )
  ).flat()

  const seen = new Set(files)
  for (const k of cache.keys()) if (k.startsWith(root) && !seen.has(k)) cache.delete(k)

  const out = await Promise.all(
    files.map(async (file): Promise<SessionSummary | null> => {
      const st = await stat(file).catch(() => null)
      if (!st) return null
      let hit = cache.get(file)
      if (!hit || hit.mtime !== st.mtimeMs || hit.size !== st.size) {
        hit = { mtime: st.mtimeMs, size: st.size, summary: await summarize(file) }
        cache.set(file, hit)
      }
      return hit.summary && { ...hit.summary, updatedAt: st.mtimeMs }
    })
  )
  return out.filter((s): s is SessionSummary => s !== null).sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Resolve `file` and refuse anything that isn't a `.jsonl` inside `root` (traversal, other drives, links out). */
async function checked(file: string, root: string): Promise<string> {
  if (!isAbsolute(file) || !file.toLowerCase().endsWith('.jsonl')) throw new Error('Not a session file.')
  let real: string
  let realRoot: string
  try {
    ;[real, realRoot] = await Promise.all([realpath(file), realpath(root)])
  } catch {
    throw new Error('Session file not found.')
  }
  const rel = relative(realRoot, real)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !real.toLowerCase().endsWith('.jsonl')) {
    throw new Error('Not a session file.')
  }
  return real
}

/** Append a session_info entry the way Pi's SessionManager.appendSessionInfo does (child of the last entry). */
export async function renameSession(file: string, name: string, root = sessionsRoot()): Promise<void> {
  const path = await checked(file, root)
  const text = await readFile(path, 'utf8')
  const ids = new Set<string>()
  let leaf: string | null = null
  let header = false
  for (const line of text.split('\n')) {
    const e = line.trim() ? parse(line) : null
    if (!e) continue
    if (e.type === 'session') header = true
    else if (typeof e.id === 'string') {
      ids.add(e.id)
      leaf = e.id
    }
  }
  if (!header) throw new Error('Not a Pi session file.')
  let id = randomUUID().slice(0, 8)
  while (ids.has(id)) id = randomUUID().slice(0, 8)
  const entry = {
    type: 'session_info',
    id,
    parentId: leaf,
    timestamp: new Date().toISOString(),
    name: name.replace(/[\r\n]+/g, ' ').trim()
  }
  await appendFile(path, (text.endsWith('\n') || text === '' ? '' : '\n') + JSON.stringify(entry) + '\n')
}

/** Move a session file to the Recycle Bin. Never a permanent delete. */
export async function deleteSession(
  file: string,
  root = sessionsRoot(),
  trash: (path: string) => Promise<void> = (p) => shell.trashItem(p)
): Promise<void> {
  const path = await checked(file, root)
  await trash(path)
  cache.delete(file)
}
