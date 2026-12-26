// The computer's side of each request (ARCHITECTURE.md v13): sessions the window has open, or opens for the phone
// through the window's own open path, each with a projection and a feed while remote control is on.
import type { EventEmitter } from 'node:events'
import { basename } from 'node:path'
import {
  PERMISSION_LEVELS,
  type ExitInfo,
  type ExtensionUiResponse,
  type OpenOptions,
  type PermissionLevel,
  type PiEvent,
  type RpcCommandInput,
  type RpcResult,
  type SessionKey,
  type SessionList,
  type SessionSummary
} from '../../shared/ipc'
import type { BeforeEnd } from '../ipc'
import { MOVES } from '../pi/moves'
import { type RemoteFate, type RemoteFolder, type RemoteModel, type RemotePush, type RemoteRequest, type RemoteSession } from '../../shared/remote'
import { MissingFile } from '../sessions'
import { fileKey } from '../sessions/file-key'
import { NotAnswering, SessionBusy, type ByPhone, type SessionManager, type Target } from '../sessions/manage'
import { reasonOf, titleWithoutPaths, withoutPaths } from './errors'
import { Feed } from './feed'
import { IdMap, isPiModel, ModelRegistry, randomId, type PiModel } from './ids'
import { MessageKeys, type Sent } from './message-keys'
import { PiQueue } from './pi-queue'
import { DIALOG_METHODS, displayPath, Projection, scrub, UNKNOWN_FOLDER } from './projection'
import { RemoteError, ThenReply, type Connection } from './server'
import { isSlashCommand, SLASH_REFUSED } from './slash'

export interface PiLike {
  send<T = unknown>(command: RpcCommandInput, mark?: () => void): Promise<RpcResult<T>>
  respondExtensionUi(response: ExtensionUiResponse): void
  readonly exit: ExitInfo | undefined
}

export interface HubEvents {
  opened: [SessionKey]
  event: [SessionKey, PiEvent]
  exit: [SessionKey, ExitInfo]
  closed: [SessionKey, ('archived' | 'deleted')?]
  sending: [SessionKey, RpcCommandInput]
  sent: [SessionKey, RpcCommandInput, RpcResult<unknown>]
  wrote: [SessionKey, RpcCommandInput]
  replied: [SessionKey, RpcCommandInput, RpcResult<unknown>, ahead: boolean]
  answered: [SessionKey, string]
  file: [SessionKey, file: string | undefined, name?: string]
  folder: [SessionKey, string | undefined]
}

export interface HostDeps {
  hub: EventEmitter<HubEvents>
  get(key: SessionKey): { pi: PiLike; cwd?: string; sessionFile?: string } | undefined
  keys(): SessionKey[]
  /** The window's open path. `onOpened` isn't called when a session on that file is open or opening already: its key
   * is returned, and one Pi runs on the file. */
  open(opts: OpenOptions, onOpened: (key: SessionKey) => void): Promise<{ key: SessionKey }>
  /** Closes a session the phone was opening, unless the window uses it too. Only `manage` closes any other. */
  abandon(key: SessionKey): Promise<void>
  claimAnswer(key: SessionKey, id: string): boolean
  beforeEnd(run: BeforeEnd): void
  listSessions(): Promise<SessionList>
  /** Renames, archives and deletes, for the window too, and hears of every command that goes to Pi. */
  manage: Pick<SessionManager, 'rename' | 'archive' | 'unarchive' | 'remove' | 'sending' | 'alsoBusy' | 'onChanged'>
  /** An existing local folder that can host Pi. */
  isFolder(path: string): boolean
  /** Models from Pi's models.json, for when no Pi is open to ask. */
  fallbackModels(): Promise<PiModel[]>
  home: string
  connections(): Connection[]
  /** Tells the window. */
  window: {
    opened(info: { key: SessionKey; cwd: string; sessionFile?: string }): void
    dialogSettled(key: SessionKey, id: string): void
    model(key: SessionKey, model: unknown): void
  }
  now?: () => number
  /** How long a request waits for a session to take the permission level. */
  levelMs?: number
  /** How long after a clear_queue the window may still send messages again (pi-queue.ts). */
  resendMs?: number
}

/** A request being worked on. Turning remote control off, or removing the phone, stops it. */
interface Job {
  phone: string
  stopped: boolean
  /** Waits for the window, which is changing what waits in Pi's queue. */
  behindWindow?: boolean
}

/** Resolved once the session has taken the computer's permission level; until then nothing from the phone reaches it. */
interface Gate {
  passed: Promise<void>
  state: 'shut' | 'open' | 'failed'
  open(): void
  fail(e: unknown): void
}

interface Live {
  key: SessionKey
  cwd?: string
  pi: PiLike
  remoteId: string
  /** The key of the file Pi writes to (fileKey), once known, and its path. The list shows the session in this file. */
  file?: string
  path?: string
  /** Events that came while the projection is being built. */
  buffer?: PiEvent[]
  projection?: Projection
  feed?: Feed
  /** The build going on or last done; rejects with what the phone is told when the conversation couldn't be read. */
  ready: Promise<void>
  /** Counts builds: only the newest one's result counts. */
  build: number
  /** The last build failed: the next request tries again. */
  broken: boolean
  gate: Gate
  exit?: ExitInfo
  updatedAt: number
}

/** A dialog Pi waits on, from any session, known from the app's start. */
interface OpenDialog {
  event: PiEvent
  timer?: NodeJS.Timeout
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const LEVEL = /^\/opm-permissions (\S+)$/
const isLevel = (v: unknown): v is PermissionLevel => PERMISSION_LEVELS.some((l) => l === v)
/** The level a command of the window sets. */
const levelIn = (cmd: RpcCommandInput): PermissionLevel | undefined => {
  const level = cmd.type === 'prompt' && typeof cmd.message === 'string' ? LEVEL.exec(cmd.message)?.[1] : undefined
  return isLevel(level) ? level : undefined
}
/** Pi ran the message as a command. It answers ok to an unknown command too, but then as a prompt for the model. */
const handled = (r: RpcResult<unknown>): boolean => r.ok && isObj(r.data) && r.data.disposition === 'handled'
const DISK_MS = 3000
const SESSIONS_MS = 250
const MAX_SESSIONS = 1000
const MAX_ARCHIVED = 1000
const LEVEL_MS = 10_000
const FILES_MS = 3000
/** Saved sessions one phone may be opening at the same time: each starts a Pi. */
const MAX_OPENING = 4

function makeGate(): Gate {
  let open: () => void = () => {}
  let fail: (e: unknown) => void = () => {}
  const passed = new Promise<void>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  passed.catch(() => {}) // whoever waits hears it; nobody may be waiting
  const gate: Gate = {
    passed,
    state: 'shut',
    open: () => {
      if (gate.state === 'shut') gate.state = 'open'
      open()
    },
    fail: (e) => {
      if (gate.state === 'shut') gate.state = 'failed'
      fail(e)
    }
  }
  return gate
}
/** Shuts it again; one that is still shut stays, with the requests waiting at it. */
const shut = (l: { gate: Gate }): void => {
  if (l.gate.state !== 'shut') l.gate = makeGate()
}

const GONE = (): RemoteError => new RemoteError('not-found', 'This session is no longer on the computer.')
const ENDED = (): RemoteError => new RemoteError('not-found', 'This session has ended.')
const STOPPED = (): RemoteError => new RemoteError('failed', 'Remote control was turned off on the computer, or this phone was removed.')
const NO_LEVEL_YET = "This session hasn't taken the computer's permission level, so the phone can't use it yet."
/** Why a message that was still waiting here never goes to Pi. */
const UNSENT = {
  stop: "The session was stopped before this message reached Pi, so it wasn't sent.",
  move: "The session went on in another conversation before this message reached Pi, so it wasn't sent.",
  compact: "The conversation was compacted on the computer before this message reached Pi, so it wasn't sent.",
  ended: "This session has ended, so the message wasn't sent.",
  off: "Remote control was turned off on the computer, or this phone was removed, so the message wasn't sent."
}
const check = (job: Job): void => {
  if (job.stopped) throw STOPPED()
}

interface Waiting {
  phone: string
  key: SessionKey
  cancel(why: string): void
}

export class RemoteHost {
  private live = new Map<SessionKey, Live>()
  private sessionIds = new IdMap<true>('s-')
  private folderIds = new IdMap<string>('f-')
  readonly models = new ModelRegistry()
  private disk?: { at: number; list: SessionSummary[] }
  /** Counts what made the list on disk out of date: one read before that is never kept or pushed. */
  private changes = 0
  /** Sessions a phone deleted: asking again is answered the same. */
  private deleted = new Set<string>()
  /** The last list that could be read. */
  private lastList: SessionSummary[] = []
  private diskById = new Map<string, SessionSummary>()
  /** The owner's last choice, from setLevel or from the window's command to a session, whichever came last. */
  private level?: PermissionLevel
  /** Counts the choices. */
  private choices = 0
  /** Sessions being opened for phones, by file or start, with the requests waiting for each. */
  private opening = new Map<string, { jobs: Set<Job>; run: Promise<Live> }>()
  /** Of those, the ones already registered: their gate opens when the level this host applies is in. */
  private phoneOpening = new Set<SessionKey>()
  /** Phones a `start` is running for. */
  private starting = new Set<string>()
  /** Sessions known to have taken the computer's permission level, whoever sent it. */
  private levelled = new Set<SessionKey>()
  /** Sessions that had taken it and moved to another conversation, where Pi starts at its own default again. */
  private lostLevel = new Set<SessionKey>()
  private moving = new Set<SessionKey>()
  private dialogs = new Map<SessionKey, Map<string, OpenDialog>>()
  private jobs = new Set<Job>()
  /** The last message of each phone to each session that has not gone to Pi yet. */
  private turns = new Map<string, Promise<void>>()
  /** Every message from a phone that has not gone to Pi yet: what ends the run or the session cancels it. */
  private waiting = new Set<Waiting>()
  /** Stops from a phone whose abort has not gone to Pi yet: a later message goes after it. */
  private stops = new Map<SessionKey, Promise<unknown>>()
  /** Sessions a phone's message went to since the queue was last cleared. */
  private queued = new Set<SessionKey>()
  /** What each open session's Pi has done with the messages sent to it, followed from the app's start. */
  private queues = new Map<SessionKey, PiQueue<Sent>>()
  private keys = new MessageKeys((phone, key, fate) => this.tellFate(phone, key, fate))
  /** Whose message a command is. */
  private messages = new WeakMap<RpcCommandInput, Sent>()
  /** Last words not sent yet, by phone, and those a connection couldn't be sent because it was behind. */
  private fates = new Map<string, Record<string, RemoteFate>>()
  private missedFates = new WeakMap<Connection, Set<string>>()
  /** The file of the conversation each epoch showed, also of sessions closed since. */
  private epochs = new Map<string, string | undefined>()
  private on = false
  private sessionsTimer?: NodeJS.Timeout
  private lastSessions = new WeakMap<Connection, string>()
  /** Counts each connection's watch and unwatch: the newest wins, whichever session opens first. */
  private watchTurn = new WeakMap<Connection, number>()
  /** An `ended` a connection couldn't be sent because it was behind. */
  private missedEnd = new WeakMap<Connection, string>()
  private off: (() => void)[] = []
  private nextStart = 1
  private readonly now: () => number

  constructor(private deps: HostDeps) {
    this.now = deps.now ?? Date.now
    // Permission levels and open dialogs are followed from the app's start, on or off: turning remote control on later
    // must not forget a stricter level the window sent, nor a question already waiting.
    deps.hub.on('sending', (key, cmd) => {
      // Counted before Pi gets it: whatever this host sends later is then never an older choice than the window's.
      const level = levelIn(cmd)
      if (level) this.chose(level)
      if (cmd.type === 'clear_queue') this.queued.delete(key)
      // Each of these ends the run in Pi. What a phone still has waiting was meant for that run.
      if (cmd.type === 'abort') {
        this.unsend(UNSENT.stop, (w) => w.key === key)
        // The window's Stop is clear_queue, then abort, and Pi keeps its queue on abort: clear what came in between.
        if (this.queued.delete(key)) void this.live.get(key)?.pi.send({ type: 'clear_queue' }).catch(() => {}) // Pi died: its exit is reported
      } else if (cmd.type === 'compact') this.unsend(UNSENT.compact, (w) => w.key === key)
      else if (MOVES.has(cmd.type)) this.unsend(UNSENT.move, (w) => w.key === key)
      this.queueOf(key).fromWindow(cmd)
      if (!MOVES.has(cmd.type)) return
      this.moving.add(key)
      if (this.levelled.delete(key)) this.lostLevel.add(key)
      const l = this.live.get(key)
      if (l) shut(l)
    })
    deps.hub.on('sent', (key, cmd, r) => {
      if (MOVES.has(cmd.type)) this.moving.delete(key)
      if (levelIn(cmd) && handled(r) && !this.moving.has(key)) this.tookLevel(key)
    })
    deps.hub.on('wrote', (key, cmd) => this.queueOf(key).wrote(cmd, this.messages.get(cmd)))
    deps.hub.on('replied', (key, cmd, r, ahead) => this.queueOf(key).answered(cmd, r, ahead))
    deps.hub.on('event', (key, e) => {
      this.followDialogs(key, e)
      this.queueOf(key).event(e)
    })
    deps.hub.on('answered', (key, id) => this.dialogDone(key, id))
    const gone = (key: SessionKey): void => {
      this.unsend(UNSENT.ended, (w) => w.key === key)
      this.queued.delete(key)
      for (const id of [...(this.dialogs.get(key)?.keys() ?? [])]) this.dialogDone(key, id)
      this.levelled.delete(key)
      this.lostLevel.delete(key)
      this.moving.delete(key)
    }
    deps.hub.on('exit', (key) => {
      gone(key)
      this.queues.get(key)?.end()
      this.queues.delete(key)
    })
    deps.hub.on('closed', (key) => {
      gone(key)
      // A Pi that is closing may still take a message up; it says no more once it has ended.
      if (this.queues.get(key)?.empty) this.queues.delete(key)
    })
    deps.beforeEnd((key, send) => {
      const q = this.queues.get(key)
      if (!q?.holdsTagged) return undefined
      // Pi ends as after an abort, which can take up what waits, and it says nothing of it. A phone hears that its
      // message is returned, so that comes out of the queue first; the window's own go the way they always do.
      const clear = { type: 'clear_queue' }
      let answered = false
      const back = (): Promise<unknown> => Promise.all(q.others(clear).map((cmd) => send(cmd)))
      return {
        done: send(clear).then((r) => {
          answered = true
          return r.ok ? back() : undefined
        }),
        // Pi reads in order, so what goes behind the clear now is back in the queue before Pi sees that its input ended.
        late: () => void (answered || back())
      }
    })
    deps.manage.alsoBusy((key) => [...this.waiting].some((w) => w.key === key))
    deps.manage.onChanged(() => {
      this.stale()
      if (this.on) this.sessionsChanged()
    })
  }

  private queueOf(key: SessionKey): PiQueue<Sent> {
    let q = this.queues.get(key)
    if (!q) this.queues.set(key, (q = new PiQueue({ ended: (sent, word) => this.keys.ended(sent, word), again: (sent) => this.keys.again(sent), resendMs: this.deps.resendMs })))
    return q
  }

  /** Several that fall together go in one push. */
  private tellFate(phone: string, key: string, fate: RemoteFate): void {
    const going = this.fates.get(phone)
    if (going) return void (going[key] = fate)
    this.fates.set(phone, { [key]: fate })
    queueMicrotask(() => {
      const fates = this.fates.get(phone) ?? {}
      this.fates.delete(phone)
      for (const c of this.deps.connections()) if (c.phone.id === phone) this.pushFates(c, fates)
    })
  }

  private pushFates(c: Connection, fates: Record<string, RemoteFate>): void {
    const missed = this.missedFates.get(c) ?? new Set()
    const ok = c.push(JSON.stringify({ t: 'fates', fates } satisfies RemotePush))
    for (const k of Object.keys(fates)) if (ok) missed.delete(k)
      else missed.add(k)
    if (missed.size) this.missedFates.set(c, missed)
    else this.missedFates.delete(c)
  }

  private followDialogs(key: SessionKey, e: PiEvent): void {
    if (e.type === 'agent_settled') {
      for (const id of [...(this.dialogs.get(key)?.keys() ?? [])]) this.dialogDone(key, id)
      return
    }
    if (e.type !== 'extension_ui_request' || typeof e.id !== 'string' || typeof e.method !== 'string' || !DIALOG_METHODS.has(e.method)) return
    const id = e.id
    const d: OpenDialog = { event: e }
    if (typeof e.timeout === 'number' && e.timeout > 0) {
      // Pi settles a dialog with a timeout on its own; it is gone on the phone then too.
      d.timer = setTimeout(() => this.settled(key, id), e.timeout)
      d.timer.unref()
    }
    let open = this.dialogs.get(key)
    if (!open) this.dialogs.set(key, (open = new Map()))
    clearTimeout(open.get(id)?.timer)
    open.set(id, d)
  }

  private dialogDone(key: SessionKey, id: string): void {
    const open = this.dialogs.get(key)
    clearTimeout(open?.get(id)?.timer)
    open?.delete(id)
    if (!open?.size) this.dialogs.delete(key)
  }

  /** The session runs at the computer's level now. One the phone is opening waits for this host's own check. */
  private tookLevel(key: SessionKey): void {
    this.levelled.add(key)
    this.lostLevel.delete(key)
    const l = this.live.get(key)
    if (!l || this.phoneOpening.has(key)) return
    if (l.gate.state === 'failed') l.gate = makeGate()
    l.gate.open()
  }

  /** The window's saved level, from the window itself. */
  setLevel(level: unknown): void {
    if (!isLevel(level)) throw new Error(`A permission level is one of: ${PERMISSION_LEVELS.join(', ')}.`)
    this.chose(level)
  }

  private chose(level: PermissionLevel): void {
    this.level = level
    this.choices++
  }

  /** What a session the phone opens gets: never looser than the window's, so read-only until main has heard one. */
  private phoneLevel(): PermissionLevel {
    return this.level ?? 'read-only'
  }

  /** Remote control turned on: every open session gets a projection, and so does every one opened from now on. */
  start(): void {
    this.on = true
    const on = <K extends keyof HubEvents>(name: K, fn: (...args: HubEvents[K]) => void): void => {
      this.deps.hub.on(name, fn as never)
      this.off.push(() => this.deps.hub.off(name, fn as never))
    }
    on('opened', (key) => this.attach(key))
    on('event', (key, e) => this.onEvent(key, e))
    on('exit', (key, info) => this.onExit(key, info))
    on('closed', (key, why) => this.onClosed(key, why))
    on('sent', (key, cmd, r) => this.onSent(key, cmd, r))
    on('answered', (key, id) => this.settled(key, id))
    on('file', (key, path) => this.onFile(key, path))
    on('folder', (key, cwd) => this.onFolder(key, cwd))
    for (const key of this.deps.keys()) this.attach(key)
  }

  /**
   * Remote control turned off: requests in progress have no effect from now on, a session one was opening is closed,
   * and projections and feeds go. Sessions that are open stay open.
   */
  stop(): void {
    this.on = false
    this.unsend(UNSENT.off, () => true)
    for (const j of this.jobs) j.stopped = true
    this.opening.clear()
    for (const off of this.off.splice(0)) off()
    for (const l of this.live.values()) this.forget(l)
    this.live.clear()
    clearTimeout(this.sessionsTimer)
    this.sessionsTimer = undefined
  }

  /** The phone was removed: the same, for what it asked for. */
  removed(phoneId: string): void {
    this.unsend(UNSENT.off, (w) => w.phone === phoneId)
    for (const j of this.jobs) if (j.phone === phoneId) j.stopped = true
    this.keys.forget(phoneId)
  }

  // ---- Sessions as they open, change and close

  private attach(key: SessionKey): void {
    if (this.live.has(key)) return
    const s = this.deps.get(key)
    if (!s) return
    const l: Live = {
      key,
      cwd: s.cwd,
      pi: s.pi,
      remoteId: this.sessionIds.id(`key:${key}`, true),
      ready: Promise.resolve(),
      build: 0,
      broken: false,
      gate: makeGate(),
      updatedAt: this.now()
    }
    this.linkFile(l, s.sessionFile)
    this.live.set(key, l)
    if (this.levelled.has(key)) l.gate.open()
    else if (this.lostLevel.has(key) && !this.moving.has(key)) void this.relevel(l)
    this.rebuild(l)
    this.sessionsChanged()
  }

  private rebuild(l: Live): void {
    l.buffer = []
    l.broken = false
    l.ready = this.build(l, ++l.build)
    l.ready.catch(() => {}) // told to whoever asks for the session, and to those watching it
  }

  /** Waits until the conversation is read, again if reading it failed before. */
  private async built(l: Live): Promise<void> {
    if (l.broken) this.rebuild(l)
    for (let r: Promise<void> | undefined; r !== l.ready; ) await (r = l.ready)
  }

  /** get_messages marks where its snapshot ends among the events; get_state after it is at least as new. */
  private async build(l: Live, run: number): Promise<void> {
    const failed = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof Error ? e.message : String(e) })
    let mark = -1
    const messages = await l.pi.send<{ messages?: unknown[] }>({ type: 'get_messages' }, () => (mark = l.buffer?.length ?? 0)).catch(failed)
    const state = await l.pi.send<Record<string, unknown>>({ type: 'get_state' }).catch(failed)
    if (this.live.get(l.key) !== l || l.build !== run) return
    const list = messages.ok ? messages.data?.messages : undefined
    const st = state.ok ? state.data : undefined
    l.feed?.stop()
    if (!Array.isArray(list) || !isObj(st)) {
      const why = !messages.ok ? messages.error : !state.ok ? state.error : 'Pi sent no conversation'
      const message = `The conversation couldn't be read: ${scrub(why, this.deps.home)}`
      l.buffer = undefined
      l.projection = undefined
      l.feed = undefined
      l.broken = true
      if (!l.exit) this.ended(l, message)
      this.sessionsChanged()
      throw l.exit ? ENDED() : new RemoteError('failed', message)
    }
    // Whoever watches gets the whole new conversation below, not the steps that lead to it.
    const watchers = this.deps.connections().filter((c) => c.watching === l.remoteId)
    for (const c of watchers) c.watching = undefined
    this.linkFile(l, typeof st.sessionFile === 'string' ? st.sessionFile : undefined)
    const p = (l.projection = new Projection({
      cwd: l.cwd,
      home: this.deps.home,
      messages: list,
      state: st,
      modelOf: (m) => this.models.remote(m),
      newId: randomId
    }))
    const epoch = randomId('e-')
    this.epochs.set(epoch, l.file)
    l.feed = new Feed({ session: l.remoteId, epoch, emit: (json) => this.toWatchers(l.remoteId, json) })
    const later = (l.buffer ?? []).slice(mark < 0 ? 0 : mark)
    l.buffer = undefined
    // Questions asked before this began, first; then what came since; then without those answered meanwhile.
    for (const d of this.dialogs.get(l.key)?.values() ?? []) p.apply(d.event, this.now())
    for (const e of later) this.apply(l, e)
    for (const piId of p.openPiIds()) if (!this.dialogs.get(l.key)?.has(piId)) l.feed.push(p.dialogAnswered(piId))
    if (l.exit) l.feed.push(p.exit(l.exit, this.now()))
    for (const c of watchers) {
      c.watching = l.remoteId
      this.sendSnapshot(c, l)
    }
    this.sessionsChanged()
  }

  /**
   * The file this session is saved in. The phone may know that file already, from the list: one id for both. When a
   * running Pi moves to another file (Fork, Clone), the phone's id moves with it, and the old file gets a new one.
   */
  private linkFile(l: Live, path: string | undefined): void {
    const file = path && fileKey(path)
    if (!file) return
    l.path = path
    if (l.file === file) return
    const known = this.sessionIds.idOf(`file:${file}`)
    if (l.file !== undefined) {
      this.sessionIds.unbind(`file:${l.file}`)
      this.diskById.delete(l.remoteId)
      this.stale()
    }
    if (known && !l.feed && l.file === undefined) {
      l.remoteId = known
      this.sessionIds.bind(`key:${l.key}`, known)
    } else {
      if (known && known !== l.remoteId) this.diskById.delete(known)
      this.sessionIds.bind(`file:${file}`, l.remoteId)
    }
    l.file = file
  }

  /** Sends the computer's level to a session that lost it, or may have, before the phone can use the session again. */
  private async relevel(l: Live): Promise<void> {
    let applied: PermissionLevel | undefined
    while (applied !== this.phoneLevel()) {
      applied = this.phoneLevel()
      const r = await this.sendLevel(l.pi, applied)
      if (this.live.get(l.key) !== l || this.moving.has(l.key)) return
      if (!handled(r)) return void this.unusable(l)
    }
    this.tookLevel(l.key)
  }

  /** Pi doesn't take a level: nothing from the phone gets in until the window's does. */
  private unusable(l: Live): RemoteError {
    const err = new RemoteError('failed', "This session couldn't take the computer's permission level, so the phone can't use it.")
    this.levelled.delete(l.key)
    shut(l)
    l.gate.fail(err)
    return err
  }

  /**
   * Runs `act` in a session that is at the owner's level. An extension the owner installed can fork or reload Pi, and
   * the level is Pi's own default again after either. A fork shows as another file in get_state, without an event; a
   * reload shows nowhere (checked with Pi 1.8.0). So the level goes in again every time. It then holds for the whole
   * run: Pi refuses to reload during one, and a fork ends it.
   *
   * `act` runs in the same tick as the check that the level Pi confirmed is still the owner's choice, and Pi takes
   * commands in order, so a choice made later also reaches Pi later. Waits as long as Pi does: the caller has the
   * time limit, and marks the job stopped. `epoch` is what the phone shows; a move after that check cancels the message.
   */
  private async atLevel<T>(id: string, job: Job, epoch: string | undefined, act: (l: Live) => Promise<T>): Promise<T> {
    for (;;) {
      const l = await this.ready(id, job)
      this.sameConversation(l, epoch)
      const { gate } = l
      const choice = this.choices
      const r = await this.sendLevel(l.pi, this.phoneLevel())
      check(job)
      if (l.exit || this.live.get(l.key) !== l) throw ENDED()
      // The owner chose again, or Pi moved: from the start.
      if (this.choices !== choice || l.gate !== gate) continue
      if (!handled(r)) throw this.unusable(l)
      const removing = this.queues.get(l.key)?.removing
      if (removing) {
        job.behindWindow = true
        await removing
        job.behindWindow = false
        check(job)
        continue
      }
      return act(l)
    }
  }

  /**
   * The epoch itself says too little: it is also new when the same conversation is read again (closed and opened, off
   * and on, after an error), and a message is refused only when it was written for another one.
   */
  private sameConversation(l: Live, epoch: string | undefined): void {
    if (epoch === undefined) return
    if (!this.epochs.has(epoch)) throw new RemoteError('invalid', 'This computer does not know that epoch.')
    const shown = this.epochs.get(epoch)
    if (shown !== undefined && l.file !== undefined && shown !== l.file) throw new RemoteError('failed', UNSENT.move)
  }

  private sendLevel(pi: PiLike, level: PermissionLevel): Promise<RpcResult<unknown>> {
    return pi.send({ type: 'prompt', message: `/opm-permissions ${level}` }).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
  }

  private onEvent(key: SessionKey, e: PiEvent): void {
    const l = this.live.get(key)
    if (!l) return
    if (l.buffer) l.buffer.push(e)
    else this.apply(l, e)
  }

  private apply(l: Live, e: PiEvent): void {
    const p = l.projection
    if (!p || !l.feed) return
    // The list orders by activity, but a token streaming in is not a change of the list.
    if (e.type === 'message_end' || e.type === 'agent_start' || e.type === 'agent_settled') l.updatedAt = this.now()
    l.feed.push(p.apply(e, this.now()))
    if (e.type === 'agent_settled') this.stale()
    this.sessionsChanged()
  }

  /** Pi said which file it is on: `manage` asks when a run begins and ends, after commands, and before it acts. */
  private onFile(key: SessionKey, path: string | undefined): void {
    const l = this.live.get(key)
    if (!l || l.exit || path === undefined) return
    if (l.file === undefined || l.file === fileKey(path)) this.linkFile(l, path)
    // A Fork of the window's is seen to when it ends (onSent). Any other move is an extension's.
    else if (!this.moving.has(key)) this.movedUnseen(l)
    this.sessionsChanged()
  }

  /** Before anything Pi says from there. */
  private onFolder(key: SessionKey, cwd: string | undefined): void {
    const l = this.live.get(key)
    if (!l) return
    l.cwd = cwd
    if (l.projection && l.feed) l.feed.push(l.projection.setFolder(cwd))
    this.sessionsChanged()
  }

  /** Pi went on in another conversation: a new projection, under the same id, once the level is back. */
  private moved(l: Live): void {
    if (this.levelled.delete(l.key)) this.lostLevel.add(l.key)
    shut(l)
    if (this.lostLevel.has(l.key)) void this.relevel(l)
    this.linkFile(l, this.deps.get(l.key)?.sessionFile) // known already after a command of the window
    this.rebuild(l)
  }

  /** An extension moved Pi, noticed only now. */
  private movedUnseen(l: Live): void {
    this.unsend(UNSENT.move, (w) => w.key === l.key)
    this.moved(l)
  }

  /** The phone is told these waiting messages weren't sent, and none of them goes to Pi later. */
  private unsend(why: string, which: (w: Waiting) => boolean): void {
    for (const w of [...this.waiting]) if (which(w)) w.cancel(why)
  }

  private onExit(key: SessionKey, info: ExitInfo): void {
    const l = this.live.get(key)
    if (!l) return
    l.exit = info
    l.gate.fail(ENDED())
    if (l.projection && l.feed) l.feed.push(l.projection.exit(info, this.now()))
    const tail = info.stderrTail.trim().split('\n').pop()?.trim()
    this.ended(l, `Pi stopped (code ${info.code ?? 'none'}).${tail ? ` ${scrub(tail, this.deps.home)}` : ''}`)
    this.sessionsChanged()
  }

  private onClosed(key: SessionKey, why?: 'archived' | 'deleted'): void {
    const l = this.live.get(key)
    if (!l) return
    this.live.delete(key)
    this.forget(l)
    if (!l.exit) this.ended(l, why === 'archived' ? 'This session was archived.' : why ? 'This session is being deleted.' : 'The session was closed on the computer.')
    this.stale()
    this.sessionsChanged()
  }

  private forget(l: Live): void {
    l.feed?.stop()
    l.gate.fail(ENDED())
  }

  private ended(l: Live, message: string): void {
    const json = JSON.stringify({ t: 'ended', session: l.remoteId, message } satisfies RemotePush)
    for (const c of this.deps.connections()) {
      if (c.watching !== l.remoteId) continue
      c.watching = undefined
      if (!c.push(json)) this.missedEnd.set(c, json)
    }
  }

  /** Models the window sets (Pi doesn't announce them). */
  private onSent(key: SessionKey, cmd: RpcCommandInput, r: RpcResult<unknown>): void {
    const l = this.live.get(key)
    if (l && MOVES.has(cmd.type)) {
      if (r.ok && !(isObj(r.data) && r.data.cancelled === true)) this.moved(l)
      else if (this.lostLevel.has(key)) void this.relevel(l)
      return
    }
    if (!r.ok) return
    if (cmd.type === 'set_model') {
      if (l?.projection && l.feed) l.feed.push(l.projection.modelChanged(r.data))
    }
  }

  /** A dialog was answered (or Pi settled it): gone on the phone. */
  private settled(key: SessionKey, piId: string): void {
    this.dialogDone(key, piId)
    const l = this.live.get(key)
    if (l?.projection && l.feed) l.feed.push(l.projection.dialogAnswered(piId))
    this.sessionsChanged()
  }

  private toWatchers(remoteId: string, json: string): void {
    for (const c of this.deps.connections()) if (c.watching === remoteId) c.push(json)
  }

  // ---- The sessions list

  private stale(): void {
    this.disk = undefined
    this.changes++
  }

  private async diskList(fresh = false): Promise<SessionSummary[]> {
    if (!fresh && this.disk && this.now() - this.disk.at < DISK_MS) return this.disk.list
    let r: SessionList
    const { changes } = this
    try {
      r = await this.deps.listSessions()
    } catch (e) {
      throw new RemoteError('failed', `The computer couldn't read its sessions folder: ${reasonOf(e, this.deps.home)}.`)
    }
    if (this.changes !== changes) return this.diskList(true)
    this.disk = { at: this.now(), list: r.sessions }
    this.lastList = r.sessions
    this.diskById = new Map(r.sessions.map((s) => [this.sessionIds.id(`file:${fileKey(s.file)}`, true), s]))
    return r.sessions
  }

  private sessionList(disk: SessionSummary[]): RemoteSession[] {
    const out = new Map<string, RemoteSession>()
    for (const s of disk) {
      const id = this.sessionIds.id(`file:${fileKey(s.file)}`, true)
      const row: RemoteSession = { id, title: s.name || s.firstPrompt || 'New session', folder: basename(s.cwd) || s.cwd, updatedAt: Math.round(s.updatedAt), open: false, status: 'idle', waiting: 0 }
      if (s.archived) row.archived = true
      if (s.ended) row.ended = s.ended
      out.set(id, row)
    }
    for (const l of this.live.values()) {
      const p = l.projection
      const prev = out.get(l.remoteId)
      const open = !l.exit
      if (!open && !prev) continue // its Pi stopped, and its file is gone or was never written
      const sum = p?.summary()
      const s: RemoteSession = {
        id: l.remoteId,
        title: p?.state().title ?? prev?.title ?? 'New session',
        folder: p?.folder() ?? (l.cwd === undefined ? UNKNOWN_FOLDER : basename(l.cwd) || l.cwd),
        updatedAt: Math.round(Math.max(prev?.updatedAt ?? 0, l.updatedAt)),
        open,
        status: open ? (sum?.status ?? 'idle') : 'idle',
        waiting: open ? (sum?.waiting ?? 0) : 0
      }
      if (open && sum?.activity) s.activity = sum.activity
      if (open && sum?.waitingFor) s.waitingFor = sum.waitingFor
      const ended = sum ? sum.ended : prev?.ended
      if (ended) s.ended = ended
      if (prev?.archived) s.archived = true
      out.set(l.remoteId, s)
    }
    const sorted = [...out.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    // Neither kind pushes the other out.
    const rest = new Set(sorted.filter((s) => !s.archived).slice(0, MAX_SESSIONS))
    const away = new Set(sorted.filter((s) => s.archived).slice(0, MAX_ARCHIVED))
    return sorted.filter((s) => rest.has(s) || away.has(s))
  }

  /** Pushes the list to every connection that asked for it, when it differs from what that connection has. */
  sessionsChanged(): void {
    if (this.sessionsTimer) return
    this.sessionsTimer = setTimeout(() => {
      this.sessionsTimer = undefined
      // While the folder can't be read, open sessions still change; the phone hears why when it asks for the list.
      void this.diskList().catch(() => this.lastList).then((disk) => {
        if (!this.on) return
        const json = JSON.stringify({ t: 'sessions', sessions: this.sessionList(disk) } satisfies RemotePush)
        for (const c of this.deps.connections()) {
          if (!c.wantsSessions || this.lastSessions.get(c) === json) continue
          if (c.push(json)) this.lastSessions.set(c, json)
        }
      })
    }, SESSIONS_MS)
  }

  /** A connection that fell behind has drained: it gets the list and its session afresh. */
  caughtUp(c: Connection): void {
    const end = this.missedEnd.get(c)
    if (end !== undefined && c.push(end)) this.missedEnd.delete(c)
    const missed = this.missedFates.get(c)
    if (missed) this.pushFates(c, this.keys.fates(c.phone.id, [...missed]))
    this.lastSessions.delete(c)
    if (c.wantsSessions) this.sessionsChanged()
    const l = this.byRemote(c.watching)
    if (l) this.sendSnapshot(c, l)
  }

  private byRemote(id: string | undefined): Live | undefined {
    if (!id) return undefined
    for (const l of this.live.values()) if (l.remoteId === id && !l.exit) return l
    return undefined
  }

  private sendSnapshot(c: Connection, l: Live): void {
    if (!l.projection || !l.feed) return
    this.flushWithout(c, l.feed)
    const snap = l.projection.snapshot()
    const push: RemotePush = { t: 'snapshot', session: l.remoteId, epoch: l.feed.epoch, seq: l.feed.seq, now: Math.round(this.now()), ...snap }
    c.push(JSON.stringify(push))
  }

  /** Sends what is queued to everyone but this connection, which gets it in a snapshot or replay right after. */
  private flushWithout(c: Connection, feed: Feed): void {
    const watching = c.watching
    c.watching = undefined
    feed.flush()
    c.watching = watching
  }

  // ---- Opening for the phone

  /** The open session with this id; opened through the window's open path when it isn't, and ready for the phone. */
  private async ensureOpen(id: string, job: Job): Promise<Live> {
    let l = this.byRemote(id)
    if (!l) {
      // Which files the open sessions are on is known once their Pi has said so.
      const unknown = [...this.live.values()].filter((x) => !x.file && !x.exit)
      if (unknown.length) await Promise.race([Promise.allSettled(unknown.map((x) => x.ready)), new Promise((r) => setTimeout(r, FILES_MS).unref())])
      if (!this.byRemote(id) && !this.diskById.has(id)) await this.diskList(true)
      check(job)
      l = this.byRemote(id)
      const s = this.diskById.get(id)
      if (!l && !s) throw GONE()
      if (!l && s) l = await this.openForPhone(fileKey(s.file), { cwd: s.cwd, sessionFile: s.file }, job)
    }
    if (!l) throw ENDED()
    if (this.phoneOpening.has(l.key)) await l.gate.passed
    await this.built(l)
    if (l.exit || this.live.get(l.key) !== l) throw ENDED()
    check(job)
    return l
  }

  private openForPhone(once: string, opts: OpenOptions, job: Job): Promise<Live> {
    const going = this.opening.get(once)
    if (going) {
      going.jobs.add(job)
      return going.run
    }
    if ([...this.opening.values()].filter((o) => [...o.jobs].some((j) => j.phone === job.phone)).length >= MAX_OPENING)
      throw new RemoteError('too-many', 'Other sessions are still opening. Try again in a moment.')
    const jobs = new Set([job])
    const entry = {
      jobs,
      run: this.doOpen(opts, () => [...jobs].some((j) => !j.stopped)).finally(() => {
        if (this.opening.get(once) === entry) this.opening.delete(once)
      })
    }
    this.opening.set(once, entry)
    return entry.run
  }

  /** `wanted`: whether a request still waits for it. When none does, the session is closed, and never used. */
  private async doOpen(opts: OpenOptions, wanted: () => boolean): Promise<Live> {
    if (!this.deps.isFolder(opts.cwd)) throw new RemoteError('not-found', 'That folder is no longer on the computer.')
    let mine = false
    let key: SessionKey
    try {
      ;({ key } = await this.deps.open(opts, (k) => {
        // Synchronously, right after the open path registered the session: nothing from the phone gets in first.
        mine = true
        this.phoneOpening.add(k)
        if (wanted()) this.deps.window.opened({ key: k, cwd: opts.cwd, sessionFile: opts.sessionFile })
      }))
    } catch (e) {
      throw new RemoteError('failed', `Pi couldn't start: ${scrub(e instanceof Error ? e.message : String(e), this.deps.home)}`)
    }
    try {
      if (mine) await this.levelOrClose(key, wanted)
    } finally {
      this.phoneOpening.delete(key)
      if (this.levelled.has(key)) this.tookLevel(key)
    }
    const l = this.live.get(key)
    if (!l) throw wanted() ? ENDED() : STOPPED()
    return l
  }

  /** The window's permission level before anything from the phone, and again if it changed while Pi took it. */
  private async levelOrClose(key: SessionKey, wanted: () => boolean): Promise<void> {
    const pi = this.deps.get(key)?.pi
    if (!pi) throw ENDED()
    let applied: PermissionLevel | undefined
    while (wanted() && applied !== this.phoneLevel()) {
      applied = this.phoneLevel()
      const r = await this.inTime(this.sendLevel(pi, applied), 'late').catch(() => undefined)
      if (r && handled(r)) continue
      const l = this.live.get(key)
      const err = l ? this.unusable(l) : ENDED()
      await this.deps.abandon(key).catch(() => {}) // open in the window too, it stays, and the gate keeps the phone out
      throw err
    }
    if (!wanted()) {
      await this.deps.abandon(key).catch(() => {})
      throw STOPPED()
    }
    this.levelled.add(key)
  }

  // ---- Requests

  async handle(c: Connection, req: RemoteRequest): Promise<unknown> {
    if (!this.on) throw STOPPED()
    const job: Job = { phone: c.phone.id, stopped: false }
    this.jobs.add(job)
    try {
      return await this.run(c, req, job)
    } finally {
      this.jobs.delete(job)
    }
  }

  /** Whatever changes something checks the job after its last wait, so nothing takes effect after off or Remove. */
  private async run(c: Connection, req: RemoteRequest, job: Job): Promise<unknown> {
    switch (req.t) {
      case 'sessions': {
        const sessions = this.sessionList(await this.diskList())
        c.wantsSessions = true
        this.lastSessions.set(c, JSON.stringify({ t: 'sessions', sessions } satisfies RemotePush))
        return { sessions }
      }
      case 'folders':
        return { folders: await this.folders() }
      case 'models':
        return this.listModels(c)
      case 'start':
        return this.startSession(req.folder, req.model, job)
      case 'watch': {
        const turn = this.nextTurn(c)
        const l = await this.ensureOpen(req.session, job)
        return new ThenReply({}, () => {
          // Another session was tapped, or none, while this one opened.
          if (this.watchTurn.get(c) !== turn || !l.feed || l.exit || this.live.get(l.key) !== l) return
          this.missedEnd.delete(c)
          c.watching = undefined
          l.feed.flush()
          const missed = l.feed.since(req.epoch, req.after)
          if (missed) for (const json of missed) c.push(json)
          c.watching = l.remoteId
          if (!missed) this.sendSnapshot(c, l)
        })
      }
      case 'unwatch':
        this.nextTurn(c)
        this.missedEnd.delete(c)
        c.watching = undefined
        return {}
      case 'history': {
        const l = this.openOnly(req.session)
        await this.built(l)
        const h = l.projection?.history(req.before)
        if (!h) throw new RemoteError('not-found', 'That part of the conversation is no longer there.')
        return h
      }
      case 'send':
        return req.key === undefined ? this.send(req, job) : this.keys.once(job.phone, req.key, req.session, (sent) => this.send(req, job, sent))
      case 'fates':
        return { fates: this.keys.fates(job.phone, req.keys) }
      case 'stop':
        return this.stopRun(req.session, job)
      case 'setModel': {
        const l = await this.ready(req.session, job)
        const m = this.models.pi(req.model)
        if (!m) throw new RemoteError('not-found', 'That model is not on the computer.')
        const cmd = { type: 'set_model', provider: m.provider, modelId: m.id }
        const r = await this.deps.manage.sending(l.key, cmd, () => l.pi.send(cmd))
        if (!r.ok) throw new RemoteError('failed', scrub(r.error, this.deps.home))
        if (l.projection && l.feed) l.feed.push(l.projection.modelChanged(isPiModel(r.data) ? r.data : m))
        this.deps.window.model(l.key, r.data ?? m)
        return {}
      }
      case 'answer':
        return this.answer(req, job)
      case 'rename':
        await this.managed(req.session, job, (t, by) => this.deps.manage.rename(t, req.name, by))
        return {}
      case 'archive':
        await this.managed(req.session, job, (t, by) => this.deps.manage.archive(t, by))
        return {}
      case 'unarchive':
        await this.managed(req.session, job, (t, by) => this.deps.manage.unarchive(t, by))
        return {}
      case 'delete':
        await this.remove(req.session, job)
        return {}
      case 'changes': {
        const l = this.openOnly(req.session)
        await this.built(l)
        return { files: l.projection?.changes() ?? [] }
      }
      case 'image': {
        const l = this.openOnly(req.session)
        await this.built(l)
        const img = l.projection?.image(req.image)
        if (!img) throw new RemoteError('not-found', 'That image is not in this session.')
        return img
      }
      case 'subagent': {
        const l = this.openOnly(req.session)
        await this.built(l)
        const one = l.projection?.subagent(req.item, req.index)
        if (!one) throw new RemoteError('not-found', 'That subagent is not in this session.')
        return one
      }
      default:
        throw new RemoteError('invalid', 'This computer does not know that request.')
    }
  }

  /** Hands an open or closed session to `manage`, and says what went wrong the way the phone hears it. */
  private async managed(id: string, job: Job, act: (t: Target, by: ByPhone) => Promise<void>): Promise<void> {
    if (!this.byRemote(id) && !this.diskById.has(id)) await this.diskList(true)
    const l = this.byRemote(id)
    // Which file a session that just opened is on shows once it is read.
    if (l && l.path === undefined) await this.built(l).catch(() => {})
    // The file whose session the phone's row shows. `manage` does nothing when Pi turns out to be on another.
    const file = l ? l.path : this.diskById.get(id)?.file
    if (!l && file === undefined) throw GONE()
    try {
      await act({ key: l?.key, file }, { check: () => check(job) })
    } catch (e) {
      if (e instanceof RemoteError) throw e
      if (e instanceof SessionBusy) throw new RemoteError('busy', e.message)
      if (e instanceof MissingFile) throw GONE()
      if (e instanceof NotAnswering) throw new RemoteError('failed', new NotAnswering(e.titles.map((t) => titleWithoutPaths(t, this.deps.home)), e.slow).message)
      throw new RemoteError('failed', scrub(withoutPaths(e instanceof Error ? e.message : String(e), file, this.deps.home), this.deps.home))
    }
  }

  private async remove(id: string, job: Job): Promise<void> {
    try {
      await this.managed(id, job, (t, by) => this.deps.manage.remove(t, by))
      this.deleted.add(id)
    } catch (e) {
      // Deleted already, and not back from the Trash since.
      if (!(e instanceof RemoteError && e.code === 'not-found' && this.deleted.has(id))) throw e
    }
  }

  /** An open session, without opening it. */
  private openOnly(id: string): Live {
    const l = this.byRemote(id)
    if (!l) throw new RemoteError('not-found', "This session isn't open on the computer.")
    return l
  }

  /** An open session that is read and has taken the computer's level, for a request that acts on it. */
  private async ready(id: string, job: Job): Promise<Live> {
    const l = this.openOnly(id)
    await this.built(l)
    // A move (Fork, Clone) meanwhile puts a new gate in place.
    for (let g: Gate | undefined; g !== l.gate; ) await this.pass((g = l.gate))
    check(job)
    if (l.exit || this.live.get(l.key) !== l) throw ENDED()
    return l
  }

  private pass(gate: Gate): Promise<void> {
    return this.inTime(gate.passed, NO_LEVEL_YET)
  }

  /** What `p` gives, or `failed` with this sentence when it takes too long. */
  private async inTime<T>(p: Promise<T>, message: string | (() => string)): Promise<T> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RemoteError('failed', typeof message === 'string' ? message : message())), this.deps.levelMs ?? LEVEL_MS)
    })
    try {
      return await Promise.race([p, late])
    } finally {
      clearTimeout(timer)
    }
  }

  private nextTurn(c: Connection): number {
    const turn = (this.watchTurn.get(c) ?? 0) + 1
    this.watchTurn.set(c, turn)
    return turn
  }

  private async folders(): Promise<RemoteFolder[]> {
    const last = new Map<string, number>()
    for (const s of await this.diskList()) last.set(s.cwd, Math.max(last.get(s.cwd) ?? 0, s.updatedAt))
    return [...last]
      .filter(([cwd]) => this.deps.isFolder(cwd))
      .sort((a, b) => b[1] - a[1])
      .map(([cwd, lastUsed]) => ({ id: this.folderIds.id(cwd, cwd), name: basename(cwd) || cwd, path: displayPath(cwd, '', this.deps.home), lastUsed: Math.round(lastUsed) }))
  }

  private async listModels(c: Connection): Promise<{ models: RemoteModel[]; current?: string }> {
    const watched = this.byRemote(c.watching)
    const asked = watched ?? [...this.live.values()].find((l) => !l.exit && l.projection)
    let list: PiModel[] = []
    if (asked) {
      const r = await asked.pi.send<{ models?: unknown[] }>({ type: 'get_available_models' })
      if (!r.ok) throw new RemoteError('failed', `The models couldn't be listed: ${scrub(r.error, this.deps.home)}`)
      if (Array.isArray(r.data?.models)) list = r.data.models.filter(isPiModel)
    } else {
      list = await this.deps.fallbackModels().catch(() => [])
    }
    const models = list.map((m) => this.models.remote(m))
    const current = (watched ?? asked)?.projection?.state().model?.id
    return current ? { models, current } : { models }
  }

  private async startSession(folder: string, model: string | undefined, job: Job): Promise<{ session: string }> {
    const cwd = this.folderIds.get(folder)
    if (!cwd || !this.deps.isFolder(cwd)) throw new RemoteError('not-found', 'That folder is no longer on the computer.')
    const m = model === undefined ? undefined : this.models.pi(model)
    if (model !== undefined && !m) throw new RemoteError('not-found', 'That model is not on the computer.')
    if (this.starting.has(job.phone)) throw new RemoteError('too-many', 'Another session is still starting. Try again in a moment.')
    this.starting.add(job.phone)
    try {
      const l = await this.openForPhone(`new:${this.nextStart++}`, { cwd }, job)
      await this.built(l).catch(() => {}) // the session is there; watching it tells the phone why it can't be read
      await this.unlessStopped(l, job)
      if (m) {
        const r = await l.pi.send({ type: 'set_model', provider: m.provider, modelId: m.id })
        await this.unlessStopped(l, job)
        if (!r.ok) {
          await this.deps.abandon(l.key).catch(() => {})
          throw new RemoteError('failed', `The model couldn't be chosen: ${scrub(r.error, this.deps.home)}`)
        }
        if (l.projection && l.feed) l.feed.push(l.projection.modelChanged(isPiModel(r.data) ? r.data : m))
        this.deps.window.model(l.key, r.data ?? m)
      }
      return { session: l.remoteId }
    } finally {
      this.starting.delete(job.phone)
    }
  }

  /** Off or Remove while a session was starting: it is closed. */
  private async unlessStopped(l: Live, job: Job): Promise<void> {
    if (!job.stopped) return
    await this.deps.abandon(l.key).catch(() => {})
    throw STOPPED()
  }

  private async send(req: Extract<RemoteRequest, { t: 'send' }>, job: Job, sent?: Sent): Promise<object> {
    if (isSlashCommand(req.text)) throw new RemoteError('invalid', SLASH_REFUSED)
    const images = req.images ?? []
    if (!req.text.trim() && !images.length) throw new RemoteError('invalid', 'The message is empty.')
    const type = req.mode === 'prompt' ? 'prompt' : req.mode === 'steer' ? 'steer' : 'follow_up'
    const cmd: RpcCommandInput = { type, message: req.text }
    if (images.length) cmd.images = images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mimeType }))
    if (sent) this.messages.set(cmd, sent)
    const r = await this.inTurn(req.session, job, req.epoch, async (l) => {
      if (images.length && l.projection?.state().model?.images === false) throw new RemoteError('invalid', "This model doesn't take images.")
      this.queued.add(l.key)
      return { answer: this.deps.manage.sending(l.key, cmd, () => l.pi.send(cmd)) }
    }).then((x) => x.answer)
    if (!r.ok) throw new RemoteError('failed', scrub(r.error, this.deps.home))
    return {}
  }

  /**
   * `act` at the owner's level (atLevel), after this phone's earlier messages to the session have gone to Pi or failed.
   * The time limit counts from here, so a message the phone was told of as failed never goes later, however many wait.
   */
  private async inTurn<T>(id: string, job: Job, epoch: string | undefined, act: (l: Live) => Promise<T>): Promise<T> {
    const { key } = this.openOnly(id)
    const queue = `${job.phone} ${key}`
    const before = [this.turns.get(queue), this.stops.get(key)]
    let done: () => void = () => {}
    const turn = new Promise<void>((r) => (done = r))
    this.turns.set(queue, turn)
    let cancel: Waiting['cancel'] = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      cancel = (why) => {
        job.stopped = true
        reject(new RemoteError('failed', why))
      }
    })
    const w: Waiting = { phone: job.phone, key, cancel }
    this.waiting.add(w)
    const run = async (): Promise<T> => {
      await Promise.all(before)
      check(job)
      return this.atLevel(id, job, epoch, (l) => {
        this.waiting.delete(w) // on its way to Pi, in this same tick
        return act(l)
      })
    }
    try {
      return await this.inTime(Promise.race([run(), cancelled]), () => {
        job.stopped = true
        if (job.behindWindow) return "The messages waiting in this session were just being changed on the computer, so the message wasn't sent. Try again."
        return this.byRemote(id)?.gate.state === 'shut' ? NO_LEVEL_YET : "Pi didn't confirm the computer's permission level in time, so the message wasn't sent. Try again."
      })
    } finally {
      this.waiting.delete(w)
      done()
      if (this.turns.get(queue) === turn) this.turns.delete(queue)
    }
  }

  /** Stop: no message that came before it goes to Pi any more, from any phone, and one that comes after goes after it. */
  private async stopRun(id: string, job: Job): Promise<{ queued?: string[]; keys?: (string | null)[] }> {
    const { key } = this.openOnly(id)
    const answered = this.keys.stopping(job.phone, id)
    try {
      const back = await this.clearAndAbort(id, key, job)
      if (!back.length) return {}
      // Another copy of it can be in the conversation: the window had sent it again.
      const keys = back.map(({ tag }) => (tag?.phone === job.phone && tag.fate === 'returned' ? tag.key : null))
      return { queued: back.map((m) => m.text), keys }
    } finally {
      setImmediate(answered) // once the answer has gone out
    }
  }

  /** The messages that Pi still held and now won't get, steering first; `tag` only when that is sure. */
  private async clearAndAbort(id: string, key: SessionKey, job: Job): Promise<{ text: string; tag?: Sent }[]> {
    this.unsend(UNSENT.stop, (w) => w.key === key)
    let sent: () => void = () => {}
    const all = Promise.all([this.stops.get(key), new Promise<void>((r) => (sent = r))])
    this.stops.set(key, all)
    void all.then(() => {
      if (this.stops.get(key) === all) this.stops.delete(key)
    })
    let abort: Promise<RpcResult<unknown>>
    let queued: string[] = []
    const clear: RpcCommandInput = { type: 'clear_queue' }
    const queue = this.queueOf(key)
    try {
      const l = await this.ready(id, job)
      const cleared = await l.pi.send<{ steering?: unknown; followUp?: unknown }>(clear)
      // One entry for each message: '' is one of photos only, and the phone that sent it puts those back.
      if (cleared.ok) queued = [cleared.data?.steering, cleared.data?.followUp].flatMap((q) => (Array.isArray(q) ? q.filter((t): t is string => typeof t === 'string') : []))
      check(job)
      this.queued.delete(key)
      const cmd = { type: 'abort' }
      abort = this.deps.manage.sending(key, cmd, () => l.pi.send(cmd))
    } finally {
      sent()
    }
    // Pi has settled by its answer, so what it was just taking up has shown.
    const r = await abort.catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
    // Only this answer still tells of those messages: they go back also when Pi died before it stopped.
    if (!r.ok && !queued.length) throw new RemoteError('failed', scrub(r.error, this.deps.home))
    return queue.handedBack(clear, queued) ?? queued.map((text) => ({ text }))
  }

  private async answer(req: Extract<RemoteRequest, { t: 'answer' }>, job: Job): Promise<object> {
    const l = await this.ready(req.session, job)
    const p = l.projection
    const piId = p?.dialogPiId(req.dialog)
    if (!p || !piId) {
      if (p?.wasDialog(req.dialog)) throw new RemoteError('already-answered', 'Already answered')
      throw new RemoteError('not-found', 'That question is no longer asked.')
    }
    const kind = p.dialogKind(req.dialog)
    const a = req.answer
    if ('confirmed' in a && kind !== 'confirm') throw new RemoteError('invalid', 'That answer does not fit the question.')
    if ('value' in a && kind === 'confirm') throw new RemoteError('invalid', 'That answer does not fit the question.')
    if ('value' in a && kind === 'select' && !p.dialogOptions(req.dialog).includes(a.value)) throw new RemoteError('invalid', 'That is not one of the choices.')
    if (!this.deps.claimAnswer(l.key, piId)) throw new RemoteError('already-answered', 'Already answered')
    l.pi.respondExtensionUi({ id: piId, ...a } as ExtensionUiResponse)
    this.settled(l.key, piId)
    this.deps.window.dialogSettled(l.key, piId)
    return {}
  }

  /** For tests and the window: the remote id main gave a session key. */
  remoteIdOf(key: SessionKey): string | undefined {
    return this.live.get(key)?.remoteId
  }
}
