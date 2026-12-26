// The one place that renames, archives, deletes and moves sessions, for the window's calls and the phone's
// (ARCHITECTURE.md v14). It refuses a session that works, closes an open one first, and tells the other side.
import type { EventEmitter } from 'node:events'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { sep } from 'node:path'
import type { MoveResult, RpcCommandInput, RpcResult, SessionChange, SessionKey, SessionList } from '../../shared/ipc'
import type { Told } from '../pi/pi-process'
import type { HubEvents } from '../remote/host'
import { withoutPaths } from '../remote/errors'
import { DIALOG_METHODS } from '../remote/projection'
import { shorten } from '../text'
import { checked, deleteSession, folderIn, MissingFile, moveSession, renameSession, sameFolder, scanSessions, summaryOf } from '.'
import type { Archive } from './archive'
import { fileKey } from './file-key'
import { sessionsRoot } from './root'

export class SessionBusy extends Error {
  constructor(why = 'This session is working or waits for an answer. Stop it first.') {
    super(why)
  }
}

/** Open sessions that don't answer, by the titles their rows have. */
export class NotAnswering extends Error {
  constructor(
    readonly titles: string[],
    /** They answer, but too slowly to say where all of them are at one moment. */
    readonly slow = false
  ) {
    const short = titles.slice(0, 3).map((t) => `“${shorten(t, 60)}”`)
    const [dont, are, them] = titles.length > 1 ? ["don't answer", 'are', 'them'] : ["doesn't answer", 'is', 'it']
    super(
      `Nothing was changed: ${short.join(', ')} ${slow ? `${are} slow to answer` : dont}, and this session may be open there by now. ${slow ? `Try again, or close` : 'Close'} ${them} in OPM Desktop on the computer first.`
    )
  }
}

/** Pi writes a session's file with its first message. */
export class NoFileYet extends Error {
  constructor() {
    super('Send a message first.')
  }
}

/**
 * The session as whoever asks sees it: the file its row shows (none when that isn't known), and its key when that row
 * is an open one. Nothing is done unless Pi says it is on that very file.
 */
export interface Target {
  key?: SessionKey
  file?: string
}

/** The phone's call. `check` throws once the phone may not act any more; it runs right before each thing that lasts. */
export interface ByPhone {
  check(): void
}

interface PiLike {
  send<T = unknown>(command: RpcCommandInput, mark?: () => void): Promise<RpcResult<T>>
}

interface OpenSession {
  pi: PiLike
  /** The file Pi said it writes to; only `learn` changes it. */
  sessionFile?: string
  /** The folder Pi runs in; undefined when it isn't known. Only `learn` and `place` change it. */
  cwd?: string
  /** The file, by fileKey, for which `cwd` is certain ('' for none). */
  folderOf?: string
  /** What opm-permissions said last. */
  told?: Told
  /** Where Pi was started, and the file of the conversation it was on when it first said; '\0' once it left that. */
  startedIn?: string
  first?: string
}

/** What of get_state is used here. */
export interface PiState {
  sessionFile?: unknown
  sessionName?: unknown
  pendingMessageCount?: unknown
  isCompacting?: unknown
}

export interface ManageDeps {
  hub: EventEmitter<HubEvents>
  get(key: SessionKey): OpenSession | undefined
  keys(): SessionKey[]
  /** The open path starting a Pi on this file right now. */
  starting(file: string): Promise<unknown> | undefined
  /** Until every Pi that was told to close is gone; undefined when none is closing. */
  closing(): Promise<unknown> | undefined
  /** Forgets the session in the same tick, and resolves once its Pi is gone. The window hears of that Pi's end from
   * `leaving` only. */
  close(key: SessionKey, why: 'archived' | 'deleted'): Promise<void>
  /** `gone`: the session went as asked. Otherwise the window is told that its Pi stopped. */
  leaving(key: SessionKey, gone: boolean): void
  /** Cancels a question that is still open, and takes it off the window and the phones. */
  withdraw(key: SessionKey, id: string): void
  archive: Archive
  /** Moves a file to the Trash or the Recycle Bin, or rejects and leaves it. */
  trash(path: string): Promise<void>
  toWindow(change: SessionChange): void
  root?: () => string
  /** How long a Pi may take to say which file it is on. */
  askMs?: number
}

export interface SessionManager {
  /** The sessions folder, each session with its mark. */
  list(): Promise<SessionList>
  rename(t: Target, name: string, by?: ByPhone): Promise<void>
  archive(t: Target, by?: ByPhone): Promise<void>
  unarchive(t: Target, by?: ByPhone): Promise<void>
  remove(t: Target, by?: ByPhone): Promise<void>
  move(file: string, cwd: string): Promise<MoveResult>
  /** Asks Pi which file it writes to. An extension can move Pi to another session at any time, and Pi says nothing of
   * it. Undefined when Pi didn't answer: then the file last known stays. */
  learn(key: SessionKey): Promise<PiState | undefined>
  /** Asks Pi where it is and returns the folder it runs in now, or undefined when that can't be known: then the session
   * has no known folder either. `ask` sends in place of the session's own `send`; `told` is what opm-permissions said
   * just now, and that is where Pi is. */
  place(key: SessionKey, ask?: PiLike['send'], told?: Told): Promise<string | undefined>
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
  /** Messages in Pi's own queue. One that comes just after a run ended stays there, with no run to take it. */
  queued: boolean
  /** Counts the news of `compacting` and `queued`. */
  heard: number
  /** The file, by fileKey, of the session those two are about ('' for none); undefined before Pi first said. */
  about?: string
  /** Pi took a prompt; its agent_start is still to come. */
  due: boolean
  runs: number
  /** `cwd`: the folder the session had when the question came. */
  dialogs: Map<string, { timer?: NodeJS.Timeout; cwd?: string }>
}

/** The open session on the file, now: as last known, or once every Pi has said which file it is on. Both throw when the
 * session asked for is on another one. */
interface Now {
  /** Every open one last known to be on the file, whichever was asked for; never throws. */
  holding(): SessionKey[]
  confirmed(): Promise<SessionKey | undefined>
  /** The same, but throws when any open session doesn't answer: enough for what takes the file away. A Pi that is on it
   * unseen would write on where it was, to a file that no list shows. */
  allConfirmed(): Promise<SessionKey | undefined>
  /** Asks only the session known to be on the file, and nobody else when it says it still is: enough for what that Pi
   * does by itself, and never for closing it or touching the file. */
  ownConfirmed(): Promise<SessionKey | undefined>
}

/** Commands that only read, and the permission level, which the app sends by itself. */
export const isLooking = (c: RpcCommandInput): boolean => c.type.startsWith('get_') || (typeof c.message === 'string' && c.message.startsWith('/opm-permissions '))

export const MESSAGES: ReadonlySet<string> = new Set(['prompt', 'steer', 'follow_up'])
const TRASH = process.platform === 'darwin' ? 'Trash' : 'Recycle Bin'
/** As Pi writes it down. */
const asNamed = (name: string): string => name.replace(/[\r\n]+/g, ' ').trim()
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const ASK_MS = 5000
/** How long a Pi's word on where it is counts when a file is taken away, and how often they are asked for a newer one. */
const FRESH_MS = 100
const ROUNDS = 10
const QUEUED = 'A message is still waiting in this session. Stop it, or send another message first.'
const MOVED = 'This session went on in another conversation, so nothing was changed. Look at it again first.'
const OPEN = 'This session is open. Close it first.'
const SILENT = "Pi didn't say which session it is on, so nothing was changed. Try again."
const NAME_MOVED = 'This session went on in another conversation just then, and the new name may be on that one. Look at both.'
const NAME_LOST = "This session doesn't have the new name: Pi was in another conversation just then, or gave it another one. Look at it again."
const NAME_UNSURE = "The name was changed, but Pi didn't say which session it is on now. Look whether this one has it."

export function createSessionManager(deps: ManageDeps): SessionManager {
  const root = deps.root ?? sessionsRoot
  const doing = new Map<SessionKey, Doing>()
  const others: ((key: SessionKey) => boolean)[] = []
  const heard: (() => void)[] = []
  const changed = (): void => heard.forEach((f) => f())

  const of = (key: SessionKey): Doing => {
    let d = doing.get(key)
    if (!d) doing.set(key, (d = { sent: 0, running: false, compacting: false, queued: false, heard: 0, due: false, runs: 0, dialogs: new Map() }))
    return d
  }
  const answered = (key: SessionKey, id: string): void => {
    const d = doing.get(key)
    clearTimeout(d?.dialogs.get(id)?.timer)
    d?.dialogs.delete(id)
  }
  /** Throws when closing it would lose something. */
  const quiet = (key: SessionKey): void => {
    const d = doing.get(key)
    if ((d !== undefined && (d.sent > 0 || d.running || d.compacting || d.due || d.dialogs.size > 0)) || others.some((f) => f(key))) throw new SessionBusy()
    if (d?.queued) throw new SessionBusy(QUEUED)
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

  /** True when it is another folder: the window was told, with the file. */
  const setFolder = (key: SessionKey, s: OpenSession, cwd: string | undefined): boolean => {
    if (cwd === s.cwd || (cwd !== undefined && s.cwd !== undefined && sameFolder(cwd, s.cwd))) return false
    s.cwd = cwd
    deps.hub.emit('folder', key, cwd)
    tell({ file: s.sessionFile ?? '', key, what: 'renamed', cwd: cwd ?? null }, true)
    // A tool's approval holds Pi where it is until it is answered; any other question may be from the folder it left.
    if (cwd !== undefined) for (const [id, q] of [...(doing.get(key)?.dialogs ?? [])]) if (q.cwd !== undefined && q.cwd !== cwd) deps.withdraw(key, id)
    return true
  }

  /** Pi is on `file` now. The folder is known from what opm-permissions said of that file, or from its header, and from
   * nothing else: a new conversation has no file yet, and its name and place don't say where it runs. Returns what
   * setFolder does. */
  const learnFolder = (key: SessionKey, s: OpenSession, file: string | undefined): boolean => {
    const at = file === undefined ? '' : fileKey(file)
    s.first ??= at
    if (s.first !== at) s.first = '\0'
    if (s.told && at === (s.told.file === undefined ? '' : fileKey(s.told.file))) {
      s.folderOf = at
      return setFolder(key, s, s.told.cwd)
    }
    if (s.folderOf === at) return false
    const read = file === undefined ? undefined : folderIn(file)
    s.folderOf = typeof read === 'string' ? at : undefined
    // Still on the conversation it was started with: in the folder it was started in, until the header says it.
    const start = read === undefined && !s.told && s.first === at ? s.startedIn : undefined
    return setFolder(key, s, read ?? start)
  }

  const learn = async (key: SessionKey, ask?: PiLike['send']): Promise<PiState | undefined> => {
    const s = deps.get(key)
    if (!s) return undefined
    let at = 0
    const send: PiLike['send'] = ask ?? ((command, mark) => s.pi.send(command, mark))
    const r = await send<PiState>({ type: 'get_state' }, () => (at = doing.get(key)?.heard ?? 0)).catch(() => undefined) // Pi died: its exit is reported
    if (!r?.ok || deps.get(key) !== s) return undefined
    const state = r.data ?? {}
    const file = typeof state.sessionFile === 'string' ? state.sessionFile : undefined
    const d = of(key)
    const now = file === undefined ? '' : fileKey(file)
    d.about ??= s.sessionFile === undefined ? now : fileKey(s.sessionFile)
    const before = s.sessionFile
    s.sessionFile = file
    const told = learnFolder(key, s, file)
    // Another conversation in the same folder: the window shows the one before until it hears of it.
    if (!told && file !== undefined && before !== undefined && fileKey(before) !== now) tell({ file, key, what: 'renamed', cwd: s.cwd ?? null }, true)
    // The session it left took its queue and its compaction along, and Pi says no more of them. News since this answer
    // may be of the new session: then the next answer settles it.
    if (d.about !== now && d.heard === at) {
      d.about = now
      d.queued = typeof state.pendingMessageCount === 'number' && state.pendingMessageCount > 0
      d.compacting = state.isCompacting === true
    }
    deps.hub.emit('file', key, file, typeof state.sessionName === 'string' ? state.sessionName : undefined)
    return state
  }
  /** The same, for only so long. */
  const learned = (key: SessionKey, ask?: PiLike['send']): Promise<PiState | undefined> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), deps.askMs ?? ASK_MS)))
    return Promise.race([learn(key, ask), late]).finally(() => clearTimeout(timer))
  }

  const place = async (key: SessionKey, ask?: PiLike['send'], told?: Told): Promise<string | undefined> => {
    const s = deps.get(key)
    if (!s) return told?.cwd
    if (told) s.told = told
    const state = await learned(key, ask)
    if (deps.get(key) !== s) return told?.cwd
    if (!state) s.folderOf = undefined // it may be anywhere by now
    if (told || !state) setFolder(key, s, told?.cwd)
    return s.cwd
  }

  /** Tells which open sessions don't answer, by the title their row has. */
  const silent = async (keys: SessionKey[], slow = false): Promise<Error> => {
    const titles = await Promise.all(
      keys.map(async (k) => {
        const file = deps.get(k)?.sessionFile
        const s = file === undefined ? undefined : await summaryOf(file, root())
        return s?.name ?? s?.firstPrompt ?? 'New session'
      })
    )
    return new NotAnswering(titles, slow)
  }

  /** A run starts: the session it runs in isn't put away any more. */
  const bringBack = async (key: SessionKey): Promise<void> => {
    // Not the file last known: a mark taken off another session would be wrong. The run's start tries again.
    if (!(await learned(key))) return
    const file = deps.get(key)?.sessionFile
    if (file === undefined) return
    await deps.archive.change([{ file, archived: false }]).then(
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
        return void bringBack(key) // also a run that a command or an extension started
      }
      case 'agent_settled':
        // Retries and compaction between turns are over too, and so is every question of the run.
        settled(key)
        return void learn(key) // a command of an extension may have moved Pi, which the window's own commands don't show
      case 'compaction_start':
      case 'compaction_end': {
        const d = of(key)
        d.compacting = e.type === 'compaction_start'
        d.heard++
        return
      }
      case 'queue_update': {
        const d = of(key)
        d.queued = [e.steering, e.followUp].some((q) => Array.isArray(q) && q.length > 0)
        d.heard++
        return
      }
      case 'extension_ui_request': {
        const { id, method, timeout } = e as { id?: unknown; method?: unknown; timeout?: unknown }
        if (typeof id !== 'string' || typeof method !== 'string' || !DIALOG_METHODS.has(method)) return
        answered(key, id)
        // Pi settles a dialog with a timeout on its own.
        const timer = typeof timeout === 'number' && timeout > 0 ? setTimeout(() => answered(key, id), timeout) : undefined
        timer?.unref()
        of(key).dialogs.set(id, { timer, cwd: deps.get(key)?.cwd })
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

  /** Runs `act` once nothing else happens to the session's file. */
  const on = <T>(t: Target, act: (file: string | undefined, now: Now) => Promise<T>): Promise<T> => {
    const { file } = t
    const name = file === undefined ? `key:${t.key}` : fileKey(file)
    const holding = (): SessionKey[] =>
      deps.keys().filter((k) => {
        const held = deps.get(k)?.sessionFile
        return held !== undefined && fileKey(held) === name
      })
    const key = (): SessionKey | undefined => {
      const on = holding()
      if (on.length > 1) throw new Error('Two open sessions are on this file. Close one of them first.')
      if (t.key === undefined || !deps.get(t.key)) return on[0]
      const held = deps.get(t.key)!.sessionFile
      if (held === undefined ? file !== undefined : on[0] !== t.key) throw new Error(MOVED)
      return t.key
    }
    const own = (): SessionKey[] => (t.key !== undefined && deps.get(t.key) ? [t.key] : holding())
    const ownConfirmed = async (): Promise<SessionKey | undefined> => {
      for (const k of own()) if (!(await learned(k)) && deps.get(k)) throw new Error(SILENT)
      return key()
    }
    // Another Pi may have gone to this file unseen; the one on it is asked last, so its answer is the freshest.
    const confirmed = async (): Promise<SessionKey | undefined> => {
      const mine = own()
      await Promise.all(deps.keys().map((k) => mine.includes(k) || learned(k)))
      return ownConfirmed()
    }
    // An extension can run its own command, and so move Pi, at any time and without a word to us. So one that doesn't
    // answer is in the way whatever it did so far, and an answer counts only for a moment: whoever gave theirs before a
    // wait, for a slow one or one that is closing, is asked again, and so is one opened meanwhile.
    const allConfirmed = async (): Promise<SessionKey | undefined> => {
      const heard = new Map<SessionKey, number>()
      const took = new Map<SessionKey, number>()
      const due = (): SessionKey[] => deps.keys().filter((k) => performance.now() - (heard.get(k) ?? -Infinity) > FRESH_MS)
      for (let round = 0; ; round++) {
        // One that was closed for not answering may still wake up until it is gone.
        for (let going = deps.closing(); going; going = deps.closing()) await going
        if (!due().length) return key()
        const rest = deps.keys()
        const slow = rest.filter((k) => (took.get(k) ?? 0) > FRESH_MS)
        if (round === ROUNDS) throw await silent(slow.length ? slow : rest, true)
        // Those that take longer are asked first, so that all their answers come at about the same time.
        const longest = Math.max(...rest.map((k) => took.get(k) ?? 0))
        const said = await Promise.all(
          rest.map(async (k) => {
            const wait = longest - (took.get(k) ?? 0)
            if (wait > 0) await new Promise((r) => setTimeout(r, wait))
            const asked = performance.now()
            const state = await learned(k)
            heard.set(k, performance.now())
            took.set(k, performance.now() - asked)
            return state !== undefined
          })
        )
        const quiet = rest.filter((k, i) => !said[i] && deps.get(k))
        const mine = own()
        const others = quiet.filter((k) => !mine.includes(k))
        if (others.length) throw await silent(others)
        if (quiet.length) throw new Error(SILENT)
      }
    }
    return locked(name, async () => {
      if (file !== undefined) await deps.starting(name)?.catch(() => {}) // whoever opens it hears why it failed
      return act(file, { holding, confirmed, allConfirmed, ownConfirmed })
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
      on(t, async (file, { confirmed, ownConfirmed }) => {
        const k = (await ownConfirmed()) ?? (await confirmed())
        by?.check()
        const s = k === undefined ? undefined : deps.get(k)
        if (k !== undefined && s) {
          // A running Pi owns its file.
          const r = await s.pi.send({ type: 'set_session_name', name })
          if (!r.ok) throw new Error(r.error)
          // It names the session it is on by then, which may be another one, or this one again.
          const given = asNamed(name)
          const state = await learned(k)
          const now = s.sessionFile
          const moved = (now && fileKey(now)) !== (file && fileKey(file))
          if (state && !moved && state.sessionName !== given) {
            const held = typeof state.sessionName === 'string' ? state.sessionName : ''
            // Pi said the new name here, whichever session it went to.
            deps.hub.emit('event', k, { type: 'session_info_changed', name: held })
            tell({ file: file ?? '', what: 'renamed', name: held }, true)
            throw new Error(NAME_LOST)
          }
          if (!state || moved) {
            // Refused, but whoever shows a session that has the name now hears it.
            if (file !== undefined && (await summaryOf(file, root()))?.name === given)
              tell({ file, key: moved || !deps.get(k) ? undefined : k, what: 'renamed', name: given }, true)
            if (now && moved && state?.sessionName === given) tell({ file: now, key: k, what: 'renamed', name: given }, true)
            changed()
            throw new Error(moved ? NAME_MOVED : NAME_UNSURE)
          }
        } else {
          if (file === undefined) throw new MissingFile()
          await renameSession(file, name, root())
        }
        tell({ file: file ?? '', key: k, what: 'renamed', name }, by !== undefined)
      }),

    archive: (t, by) =>
      on(t, async (file, { confirmed }) => {
        const still = async (): Promise<SessionKey | undefined> => {
          const k = await confirmed()
          by?.check()
          if (k !== undefined) quiet(k)
          return k
        }
        const before = await still()
        if (file === undefined) throw new NoFileYet()
        await checked(file, root()).catch((e: unknown) => {
          throw e instanceof MissingFile && before !== undefined ? new NoFileYet() : e
        })
        // The mark first: when it can't be saved, the session stays open.
        const marked = await deps.archive.change([{ file, archived: true }])
        let k: SessionKey | undefined
        let closing: Promise<void> | undefined
        try {
          k = await still()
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
      on(t, async (file, { holding }) => {
        by?.check()
        if (file === undefined || !(await deps.archive.change([{ file, archived: false }]))) return
        // Done, however many open sessions are on it: it closes none and changes nothing in them.
        const open = holding()
        tell({ file, key: open.find((k) => k === t.key) ?? open[0], what: 'unarchived' }, by !== undefined)
      }),

    remove: (t, by) =>
      on(t, async (file, { allConfirmed }) => {
        const missing = (e: unknown): boolean => {
          if (e instanceof MissingFile) return true
          throw e
        }
        // Whether it may be deleted at all, before anything is closed.
        const none = file === undefined || (await checked(file, root()).then(() => false, missing))
        const k = await allConfirmed()
        by?.check()
        if (none && k === undefined) throw new MissingFile()
        if (k !== undefined) {
          quiet(k)
          await deps.close(k, 'deleted') // forgotten in the same tick as the check: nothing can start in between
        }
        let gone = false
        try {
          // Closing it took a while, too.
          if (k !== undefined && (await allConfirmed()) !== undefined) throw new Error(OPEN)
          by?.check()
          // Only ever to the Trash. When that fails the file stays where it is.
          if (file !== undefined)
            await deleteSession(file, root(), async (path) => {
              try {
                await deps.trash(path)
              } catch (e) {
                throw new Error(`The session couldn't be moved to the ${TRASH}: ${withoutPaths(messageOf(e), path, homedir())}`, { cause: e })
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
      on({ file }, async (_f, { allConfirmed }) => {
        const marked = await deps.archive.has(file)
        // The window closes its Pi first; a phone may have opened the session since.
        if ((await allConfirmed()) !== undefined) throw new Error(OPEN)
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
      if (MESSAGES.has(cmd.type) && !(typeof cmd.message === 'string' && cmd.message.startsWith('/'))) void bringBack(key)
      try {
        const r = await send()
        if (r.ok && (r.data as { disposition?: unknown } | undefined)?.disposition === 'started' && d.runs === runs) d.due = true
        return r
      } finally {
        d.sent--
      }
    },
    learn: (key) => learn(key),
    place,
    answered,
    working: (file) => locks.get(file),
    alsoBusy: (fn) => void others.push(fn),
    onChanged: (cb) => void heard.push(cb)
  }
}
