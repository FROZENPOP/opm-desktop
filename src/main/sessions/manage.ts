// The one place that renames, archives, deletes and moves sessions, for the window's calls and the phone's
// (ARCHITECTURE.md v14). It refuses a session that works, closes an open one first, and tells the other side.
import type { EventEmitter } from 'node:events'
import { stat } from 'node:fs/promises'
import { sep } from 'node:path'
import type { MoveResult, RpcCommandInput, RpcResult, SessionChange, SessionKey, SessionList } from '../../shared/ipc'
import type { HubEvents } from '../remote/host'
import { DIALOG_METHODS } from '../remote/projection'
import { checked, deleteSession, MissingFile, moveSession, renameSession, scanSessions } from '.'
import type { Archive } from './archive'
import { fileKey } from './file-key'
import { sessionsRoot } from './root'

export class SessionBusy extends Error {
  constructor() {
    super('This session is working or waits for an answer. Stop it first.')
  }
}

/** Pi writes a session's file with its first message. */
export class NoFileYet extends Error {
  constructor() {
    super('Send a message first.')
  }
}

/** A session: by its key while it is open, by its file, or both. */
export interface Target {
  key?: SessionKey
  file?: string
}

/** The phone's call. `check` throws once the phone may not act any more; it runs right before each thing that lasts. */
export interface ByPhone {
  check(): void
}

interface OpenSession {
  pi: { send(command: RpcCommandInput): Promise<RpcResult<unknown>> }
  sessionFile?: string
}

export interface ManageDeps {
  hub: EventEmitter<HubEvents>
  get(key: SessionKey): OpenSession | undefined
  /** The open session on this file, by fileKey. */
  onFile(file: string): SessionKey | undefined
  /** The open path starting a Pi on this file right now. */
  starting(file: string): Promise<unknown> | undefined
  /** Asks Pi which file it writes to, into `sessionFile`. */
  learnFile(key: SessionKey): Promise<void>
  /** Forgets the session in the same tick, and resolves once its Pi is gone. The window hears of that Pi's end from
   * `leaving` only. */
  close(key: SessionKey, why: 'archived' | 'deleted'): Promise<void>
  /** `gone`: the session went as asked. Otherwise the window is told that its Pi stopped. */
  leaving(key: SessionKey, gone: boolean): void
  archive: Archive
  /** Moves a file to the Trash or the Recycle Bin, or rejects and leaves it. */
  trash(path: string): Promise<void>
  toWindow(change: SessionChange): void
  root?: () => string
}

export interface SessionManager {
  /** The sessions folder, each session with its mark. */
  list(): Promise<SessionList>
  rename(t: Target, name: string, by?: ByPhone): Promise<void>
  archive(t: Target, by?: ByPhone): Promise<void>
  unarchive(t: Target, by?: ByPhone): Promise<void>
  remove(t: Target, by?: ByPhone): Promise<void>
  move(file: string, cwd: string): Promise<MoveResult>
  /** Every command to Pi, from the window or a phone, goes out in here: until its answer the session is busy, and a
   * message brings an archived session back. */
  sending<T>(key: SessionKey, cmd: RpcCommandInput, send: () => Promise<RpcResult<T>>): Promise<RpcResult<T>>
  /** A dialog was answered, on either side. */
  answered(key: SessionKey, id: string): void
  /** What is being done to this file (fileKey): an open waits for it. */
  working(file: string): Promise<unknown> | undefined
  /** More reasons for `busy`, that main can't see from Pi. */
  alsoBusy(fn: (key: SessionKey) => boolean): void
  /** After any change, from either side. */
  onChanged(cb: () => void): void
}

/** What a session is doing, from Pi's events and the commands on their way. */
interface Doing {
  /** Commands Pi hasn't answered. */
  sent: number
  running: boolean
  compacting: boolean
  /** Pi took a prompt; its agent_start is still to come. */
  due: boolean
  runs: number
  dialogs: Map<string, NodeJS.Timeout | undefined>
}

/** Commands that only read, and the permission level, which the app sends by itself. */
export const isLooking = (c: RpcCommandInput): boolean => c.type.startsWith('get_') || (typeof c.message === 'string' && c.message.startsWith('/opm-permissions '))

const MESSAGES = new Set(['prompt', 'steer', 'follow_up'])
const TRASH = process.platform === 'darwin' ? 'Trash' : 'Recycle Bin'
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export function createSessionManager(deps: ManageDeps): SessionManager {
  const root = deps.root ?? sessionsRoot
  const doing = new Map<SessionKey, Doing>()
  const others: ((key: SessionKey) => boolean)[] = []
  const heard: (() => void)[] = []
  const changed = (): void => heard.forEach((f) => f())

  const of = (key: SessionKey): Doing => {
    let d = doing.get(key)
    if (!d) doing.set(key, (d = { sent: 0, running: false, compacting: false, due: false, runs: 0, dialogs: new Map() }))
    return d
  }
  const answered = (key: SessionKey, id: string): void => {
    const d = doing.get(key)
    clearTimeout(d?.dialogs.get(id))
    d?.dialogs.delete(id)
  }
  const busy = (key: SessionKey): boolean => {
    const d = doing.get(key)
    return (d !== undefined && (d.sent > 0 || d.running || d.compacting || d.due || d.dialogs.size > 0)) || others.some((f) => f(key))
  }
  const forget = (key: SessionKey): void => {
    for (const id of [...(doing.get(key)?.dialogs.keys() ?? [])]) answered(key, id)
    doing.delete(key)
  }

  const settled = (key: SessionKey): void => {
    const d = of(key)
    d.running = false
    d.due = false
    for (const id of [...d.dialogs.keys()]) answered(key, id)
  }

  const tell = (change: SessionChange, window: boolean): void => {
    if (window) deps.toWindow(change)
    changed()
  }

  /** A run starts: the session isn't put away any more. */
  const bringBack = (key: SessionKey): void => {
    const file = deps.get(key)?.sessionFile
    if (file === undefined) return
    void deps.archive.change([{ file, archived: false }]).then(
      (did) => did && tell({ file, key, what: 'unarchived' }, true),
      () => {} // the list couldn't be read: nothing shows as archived; or not saved: it still does, and the next message tries again
    )
  }

  deps.hub.on('event', (key, e) => {
    switch (e.type) {
      case 'agent_start': {
        const d = of(key)
        d.running = true
        d.due = false
        d.runs++
        return bringBack(key) // also a run that a command or an extension started
      }
      case 'agent_settled':
        // Retries and compaction between turns are over too, and so is every question of the run.
        return settled(key)
      case 'compaction_start':
        of(key).compacting = true
        return
      case 'compaction_end':
        of(key).compacting = false
        return
      case 'extension_ui_request': {
        const { id, method, timeout } = e as { id?: unknown; method?: unknown; timeout?: unknown }
        if (typeof id !== 'string' || typeof method !== 'string' || !DIALOG_METHODS.has(method)) return
        answered(key, id)
        // Pi settles a dialog with a timeout on its own.
        const timer = typeof timeout === 'number' && timeout > 0 ? setTimeout(() => answered(key, id), timeout) : undefined
        timer?.unref()
        of(key).dialogs.set(id, timer)
      }
    }
  })
  deps.hub.on('exit', forget)
  deps.hub.on('closed', forget)

  // One thing at a time per file; opening it waits too (`working`).
  const locks = new Map<string, Promise<unknown>>()
  const locked = <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const run = (locks.get(name) ?? Promise.resolve()).then(fn)
    const end: Promise<unknown> = run
      .catch(() => {})
      .then(() => {
        if (locks.get(name) === end) locks.delete(name)
      })
    locks.set(name, end)
    return run
  }

  /** Runs `act` once nothing else happens to the session's file. `key()` is the open session on it, at that moment. */
  const on = async <T>(t: Target, act: (file: string | undefined, key: () => SessionKey | undefined) => Promise<T>): Promise<T> => {
    const s = t.key === undefined ? undefined : deps.get(t.key)
    if (t.key !== undefined && s && s.sessionFile === undefined) await deps.learnFile(t.key)
    const file = s?.sessionFile ?? t.file
    const name = file === undefined ? `key:${t.key}` : fileKey(file)
    return locked(name, async () => {
      if (file !== undefined) await deps.starting(name)?.catch(() => {}) // whoever opens it hears why it failed
      return act(file, () => {
        const now = t.key === undefined ? undefined : deps.get(t.key)
        // Pi went on in another file (Fork) while this waited: what was asked for isn't clear any more.
        if (now?.sessionFile !== undefined && fileKey(now.sessionFile) !== name) throw new SessionBusy()
        return (file === undefined ? undefined : deps.onFile(name)) ?? (now ? t.key : undefined)
      })
    })
  }

  /** The files marked but gone for good lose their mark. One whose folder couldn't be read keeps it. */
  const prune = async (marks: Map<string, string>, seen: Set<string>, closed: string[]): Promise<void> => {
    const inside = (file: string, dir: string): boolean => fileKey(file).startsWith(fileKey(dir) + sep)
    const gone: { file: string; archived: false }[] = []
    for (const [key, file] of marks) {
      if (seen.has(key) || !inside(file, root()) || closed.some((d) => inside(file, d))) continue
      const there = await stat(file).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
      )
      if (!there) gone.push({ file, archived: false })
    }
    if (gone.length) await deps.archive.change(gone).catch(() => {}) // tried again with the next list
  }

  return {
    async list() {
      const scan = await scanSessions(root())
      const marks = await deps.archive.all()
      if (!marks.size) return { sessions: scan.sessions, unreadable: scan.unreadable }
      await prune(marks, new Set([...scan.files].map((f) => fileKey(f))), scan.closed)
      return { sessions: scan.sessions.map((s) => (marks.has(fileKey(s.file)) ? { ...s, archived: true } : s)), unreadable: scan.unreadable }
    },

    rename: (t, name, by) =>
      on(t, async (file, key) => {
        by?.check()
        const k = key()
        const s = k === undefined ? undefined : deps.get(k)
        if (s) {
          // A running Pi owns its file.
          const r = await s.pi.send({ type: 'set_session_name', name })
          if (!r.ok) throw new Error(r.error)
        } else {
          if (file === undefined) throw new MissingFile()
          await renameSession(file, name, root())
        }
        tell({ file: file ?? '', key: k, what: 'renamed', name }, by !== undefined)
      }),

    archive: (t, by) =>
      on(t, async (file, key) => {
        if (file === undefined) throw new NoFileYet()
        await checked(file, root()).catch((e: unknown) => {
          throw e instanceof MissingFile && key() !== undefined ? new NoFileYet() : e
        })
        const quiet = (): SessionKey | undefined => {
          by?.check()
          const k = key()
          if (k !== undefined && busy(k)) throw new SessionBusy()
          return k
        }
        quiet()
        // The mark first: when it can't be saved, the session stays open.
        const marked = await deps.archive.change([{ file, archived: true }])
        let k: SessionKey | undefined
        let closing: Promise<void> | undefined
        try {
          k = quiet()
          // In the same tick as the check: nothing can start in between.
          if (k !== undefined) closing = deps.close(k, 'archived')
        } catch (e) {
          if (marked) await deps.archive.change([{ file, archived: false }])
          throw e
        }
        if (marked || k !== undefined) tell({ file, key: k, what: 'archived' }, by !== undefined || k !== undefined)
        await closing
        if (k !== undefined) deps.leaving(k, true)
      }),

    unarchive: (t, by) =>
      on(t, async (file, key) => {
        by?.check()
        if (file === undefined || !(await deps.archive.change([{ file, archived: false }]))) return
        tell({ file, key: key(), what: 'unarchived' }, by !== undefined)
      }),

    remove: (t, by) =>
      on(t, async (file, key) => {
        const missing = (e: unknown): boolean => {
          if (e instanceof MissingFile) return true
          throw e
        }
        // Whether it may be deleted at all, before anything is closed.
        const none = file === undefined || (await checked(file, root()).then(() => false, missing))
        by?.check()
        const k = key()
        if (none && k === undefined) throw new MissingFile()
        if (k !== undefined) {
          if (busy(k)) throw new SessionBusy()
          await deps.close(k, 'deleted') // forgotten in the same tick as the check: nothing can start in between
        }
        let gone = false
        try {
          by?.check()
          // Only ever to the Trash. When that fails the file stays where it is.
          if (file !== undefined)
            await deleteSession(file, root(), async (path) => {
              try {
                await deps.trash(path)
              } catch (e) {
                throw new Error(`The session couldn't be moved to the ${TRASH}: ${messageOf(e)}`, { cause: e })
              }
            }).catch((e: unknown) => {
              if (!none) throw e
              missing(e) // a session with nothing said in it has no file
            })
          gone = true
        } finally {
          if (k !== undefined) deps.leaving(k, gone)
        }
        if (file !== undefined) await deps.archive.change([{ file, archived: false }]).catch(() => {}) // the next list drops it
        tell({ file: file ?? '', key: k, what: 'deleted' }, by !== undefined || k !== undefined)
      }),

    move: (file, cwd) =>
      on({ file }, async (_f, key) => {
        // The window closes its Pi first; a phone may have opened the session since.
        if (key() !== undefined) throw new Error('This session is open. Close it first.')
        const marked = await deps.archive.has(file)
        const r = await moveSession(file, cwd, root(), deps.trash)
        try {
          if (marked && fileKey(r.file) !== fileKey(file))
            await deps.archive.change([
              { file: r.file, archived: true },
              { file, archived: false }
            ])
        } catch (e) {
          throw new Error(`The session was moved, but it isn't archived any more: ${messageOf(e)}`, { cause: e })
        } finally {
          changed()
        }
        return r
      }),

    async sending(key, cmd, send) {
      if (isLooking(cmd)) return send()
      const d = of(key)
      const { runs } = d
      d.sent++
      // Text that starts with a slash may be a command that starts no run; when it starts one, agent_start says so.
      if (MESSAGES.has(cmd.type) && !(typeof cmd.message === 'string' && cmd.message.startsWith('/'))) bringBack(key)
      try {
        const r = await send()
        if (r.ok && (r.data as { disposition?: unknown } | undefined)?.disposition === 'started' && d.runs === runs) d.due = true
        return r
      } finally {
        d.sent--
      }
    },
    answered,
    working: (file) => locks.get(file),
    alsoBusy: (fn) => void others.push(fn),
    onChanged: (cb) => void heard.push(cb)
  }
}
