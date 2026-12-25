import { randomUUID } from 'node:crypto'
import { closeSync, createReadStream, openSync, readSync, realpathSync } from 'node:fs'
import { access, appendFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { shell } from 'electron'
import type { MoveResult, SessionList, SessionSummary } from '../../shared/ipc'
import { isNetworkPath } from '../files'
import { firstChars } from '../text'
import { sessionsRoot } from './root'

export { sessionsRoot }

/** Far more than a header has. */
const HEADER_BYTES = 64 * 1024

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

/** Header, latest session_info name and first user prompt; null for a malformed or empty file. I/O errors throw. */
async function summarize(file: string): Promise<Summary | null> {
  let header: Summary | null = null
  /** The last line that can say how a run ended; read once, at the end. */
  let last = ''
  const onLine = (raw: string): boolean => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line.trim()) return true
    if (!header) {
      const h = parse(line)
      if (h?.type !== 'session' || typeof h.id !== 'string' || typeof h.cwd !== 'string') return false
      header = { file, id: h.id, cwd: h.cwd }
      return true
    }
    if (line.includes('"stopReason"') || line.includes('"user"')) last = line
    if (line.includes('"session_info"')) {
      const e = parse(line)
      if (e?.type === 'session_info') header.name = typeof e.name === 'string' ? e.name.trim() || undefined : undefined
    } else if (!header.firstPrompt && line.includes('"user"')) {
      const e = parse(line)
      const trimmed = (e ? userText(e) : undefined)?.trim().replace(/\s+/g, ' ')
      if (trimmed) header.firstPrompt = firstChars(trimmed, 120)
    }
    return true
  }
  // ponytail: the name can be in any line, so the whole file is read; the path+mtime+size cache keeps repeat scans cheap.
  const stream = createReadStream(file, { encoding: 'utf8' })
  let pending: string[] = [] // pieces of a line that spans chunks; joined only once its newline arrives
  try {
    for await (const chunk of stream as AsyncIterable<string>) {
      let start = 0
      for (let nl = chunk.indexOf('\n'); nl !== -1; nl = chunk.indexOf('\n', start)) {
        const piece = chunk.slice(start, nl)
        const line = pending.length ? pending.join('') + piece : piece
        pending = []
        start = nl + 1
        if (!onLine(line)) return null
      }
      if (start < chunk.length) pending.push(chunk.slice(start))
    }
    if (!onLine(pending.join(''))) return null
  } finally {
    stream.destroy()
  }
  const ended = endOf(last)
  if (header && ended) (header as Summary).ended = ended
  return header
}

/** The same folder, also when one of them goes through a link. One on a share isn't touched. */
export function sameFolder(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true
  if (isNetworkPath(a) || isNetworkPath(b)) return false
  try {
    return realpathSync.native(a) === realpathSync.native(b)
  } catch {
    return false // one of them is gone
  }
}

/**
 * The folder a session's file says it runs in, read at once so that nothing happens in between. Undefined when there is
 * no such file yet; null when it can't be read or says none. A file on a share isn't touched.
 */
export function folderIn(file: string): string | null | undefined {
  if (isNetworkPath(file)) return null
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(HEADER_BYTES)
    const h = parse(buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)).split('\n', 1)[0])
    return h?.type === 'session' && typeof h.cwd === 'string' && isAbsolute(h.cwd) ? h.cwd : null
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** How the run ended whose last message this is: Pi writes an assistant message for a stop and for an error too. */
function endOf(line: string): Summary['ended'] {
  const m = parse(line)?.message as { role?: unknown; stopReason?: unknown } | undefined
  if (m?.role !== 'assistant') return undefined
  return m.stopReason === 'aborted' ? 'stopped' : m.stopReason === 'error' ? 'failed' : undefined
}

/** Run `fn` over `items` with at most `limit` in flight (an unbounded fan-out runs out of file handles). */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}


/** What a scan of the sessions folder found, for telling a file that is gone from one that couldn't be read. */
export interface Scan extends SessionList {
  /** Every session file seen, readable or not. */
  files: Set<string>
  /** Folders that couldn't be read; the root itself when it isn't there. */
  closed: string[]
}

/**
 * Every session under `root` (one folder per cwd, or directly in the root), newest first. A missing root is empty; a malformed or empty file
 * is skipped quietly; a file or folder that can't be read is counted in `unreadable` and never cached.
 */
export async function listSessions(root = sessionsRoot()): Promise<SessionList> {
  const { sessions, unreadable } = await scanSessions(root)
  return { sessions, unreadable }
}

export async function scanSessions(root = sessionsRoot()): Promise<Scan> {
  let dirs: string[]
  let flat: string[] // PI_CODING_AGENT_SESSION_DIR: Pi writes the files straight into the root, no per-cwd folder
  try {
    const entries = await readdir(root, { withFileTypes: true })
    dirs = entries.filter((d) => d.isDirectory()).map((d) => join(root, d.name))
    flat = entries.filter((f) => f.isFile() && f.name.endsWith('.jsonl')).map((f) => join(root, f.name))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { sessions: [], unreadable: 0, files: new Set(), closed: [root] }
    throw new Error(`Could not read the sessions folder ${root}: ${(e as Error).message}`, { cause: e })
  }
  let unreadable = 0
  const closed: string[] = []
  const files = (
    await pool(dirs, 16, async (d) => {
      try {
        return (await readdir(d, { withFileTypes: true }))
          .filter((f) => f.isFile() && f.name.endsWith('.jsonl'))
          .map((f) => join(d, f.name))
      } catch {
        unreadable++
        closed.push(d)
        return []
      }
    })
  ).flat()
  files.push(...flat)

  const seen = new Set(files)
  for (const k of cache.keys()) if (k.startsWith(root) && !seen.has(k)) cache.delete(k)

  const out = await pool(files, 16, async (file): Promise<SessionSummary | null> => {
    try {
      const st = await stat(file)
      let hit = cache.get(file)
      if (!hit || hit.mtime !== st.mtimeMs || hit.size !== st.size) {
        hit = { mtime: st.mtimeMs, size: st.size, summary: await summarize(file) }
        cache.set(file, hit)
      }
      return hit.summary && { ...hit.summary, updatedAt: st.mtimeMs }
    } catch (e) {
      // Deleted between readdir and now: gone, not an error.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unreadable++
      return null
    }
  })
  const sessions = out.filter((s): s is SessionSummary => s !== null).sort((a, b) => b.updatedAt - a.updatedAt)
  return { sessions, unreadable, files: seen, closed }
}

/** The file is really gone, not only unreadable. */
export class MissingFile extends Error {
  constructor() {
    super('Session file not found.')
  }
}

/** Resolve `file` and refuse anything that isn't a `.jsonl` inside `root` (traversal, other drives, links out). */
export async function checked(file: string, root = sessionsRoot()): Promise<string> {
  if (!isAbsolute(file) || !file.toLowerCase().endsWith('.jsonl')) throw new Error('Not a session file.')
  let real: string
  let realRoot: string
  try {
    ;[real, realRoot] = await Promise.all([realpath(file), realpath(root)])
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new MissingFile()
    throw new Error(`The session file couldn't be read (${code}).`, { cause: e })
  }
  const rel = relative(realRoot, real)
  // A listed file that has since become a link, or whose folder has, leads to another session.
  const fold = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? p.normalize('NFC').toLowerCase() : p)
  const under = (dir: string): string => relative(fold(resolve(dir)), fold(resolve(file)))
  if (![root, realRoot].some((dir) => under(dir) === fold(rel))) throw new Error('Not a session file.')
  if (!(await stat(real)).isFile()) throw new Error('Not a session file.')
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel) || !real.toLowerCase().endsWith('.jsonl')) {
    throw new Error('Not a session file.')
  }
  return real
}

/** What the list says of this one file; undefined when that can't be read. */
export const summaryOf = (file: string, root = sessionsRoot()): Promise<Summary | undefined> =>
  checked(file, root)
    .then(summarize)
    .then((s) => s ?? undefined, () => undefined)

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

/** Pi's folder for a cwd's sessions, named the way its SessionManager names it. */
export const sessionDirFor = (cwd: string, root = sessionsRoot()): string =>
  join(root, `--${resolve(cwd).replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)

/**
 * Move a session to another folder: Pi runs its tools in the cwd of the file's header, so the header gets the new
 * cwd. The moved copy goes into that folder's sessions folder and the old file to the Recycle Bin (in a flat
 * PI_CODING_AGENT_SESSION_DIR it is rewritten where it is). The session's Pi must not be running. Resolves to the
 * file's new path, and `leftover` when the old file couldn't be recycled.
 */
export async function moveSession(
  file: string,
  cwd: string,
  root = sessionsRoot(),
  trash: (path: string) => Promise<void> = async (p) => shell.trashItem(p)
): Promise<MoveResult> {
  const path = await checked(file, root)
  const text = await readFile(path, 'utf8')
  const nl = text.indexOf('\n')
  const header = parse(nl === -1 ? text : text.slice(0, nl).replace(/\r$/, ''))
  if (header?.type !== 'session') throw new Error('Not a Pi session file.')
  const target = resolve(cwd)
  const moved = JSON.stringify({ ...header, cwd: target }) + (nl === -1 ? '\n' : text.slice(nl))
  const realRoot = await realpath(root)
  const dir = dirname(path) === realRoot ? realRoot : sessionDirFor(target, realRoot)
  const dest = join(dir, basename(path))
  const elsewhere = dest.toLowerCase() !== path.toLowerCase()
  if (elsewhere && (await access(dest).then(() => true, () => false))) {
    throw new Error('A session with this file name is already in that folder.')
  }
  await mkdir(dir, { recursive: true })
  // The moved copy is written whole to a temp file, then renamed into place: until that rename nothing has
  // changed, and a full disk or a crash never leaves a session cut short. A leftover temp file is overwritten.
  const temp = `${dest}.moving`
  try {
    await writeFile(temp, moved)
    await rename(temp, dest)
  } catch (e) {
    await rm(temp, { force: true }).catch(() => {}) // only our temp copy
    throw e
  }
  cache.delete(file)
  // The old file goes to the Recycle Bin, never a permanent delete. If that fails the move still stands, and the
  // caller says so: the old copy stays behind, whole, under its old folder.
  if (elsewhere && !(await trash(path).then(() => true, () => false))) return { file: dest, leftover: path }
  return { file: dest }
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
