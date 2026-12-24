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
import { type RemoteFolder, type RemoteModel, type RemotePush, type RemoteRequest, type RemoteSession } from '../../shared/remote'
import { Feed } from './feed'
import { IdMap, isPiModel, ModelRegistry, type PiModel } from './ids'
import { displayPath, Projection, scrub } from './projection'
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
  closed: [SessionKey]
  sent: [SessionKey, RpcCommandInput, RpcResult<unknown>]
  answered: [SessionKey, string]
}

export interface HostDeps {
  hub: EventEmitter<HubEvents>
  get(key: SessionKey): { pi: PiLike; cwd: string } | undefined
  keys(): SessionKey[]
  open(opts: OpenOptions, onOpened: (key: SessionKey) => void): Promise<{ key: SessionKey }>
  close(key: SessionKey): Promise<void>
  claimAnswer(key: SessionKey, id: string): boolean
  listSessions(): Promise<SessionList>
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
  epoch?: () => string
}

interface Live {
  key: SessionKey
  cwd: string
  pi: PiLike
  remoteId: string
  sessionFile?: string
  /** Events that came before the projection was built. */
  buffer?: PiEvent[]
  projection?: Projection
  feed?: Feed
  ready: Promise<void>
  /** A session the phone opened takes nothing from the phone until the window's permission level is applied. */
  gate: Promise<void>
  exit?: ExitInfo
  updatedAt: number
  timers: Set<NodeJS.Timeout>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const LEVEL = /^\/opm-permissions (\S+)$/
const isLevel = (v: unknown): v is PermissionLevel => PERMISSION_LEVELS.some((l) => l === v)
/** Pi ran the message as a command. It answers ok to an unknown command too, but then as a prompt for the model. */
const handled = (r: RpcResult<unknown>): boolean => r.ok && isObj(r.data) && r.data.disposition === 'handled'
const DISK_MS = 3000
const SESSIONS_MS = 250
const MAX_SESSIONS = 1000

export class RemoteHost {
  private live = new Map<SessionKey, Live>()
  private sessionIds = new IdMap<true>('s-')
  private folderIds = new IdMap<string>('f-')
  readonly models = new ModelRegistry()
  private disk?: { at: number; list: SessionSummary[] }
  private diskById = new Map<string, SessionSummary>()
  /** The level the window told main it has saved (setLevel). */
  private toldLevel?: PermissionLevel
  /** The last level the window sent to a session, for when it told main none. */
  private seenLevel?: PermissionLevel
  private opening = new Map<string, Promise<Live>>()
  private sessionsTimer?: NodeJS.Timeout
  private lastSessions = new WeakMap<Connection, string>()
  private off: (() => void)[] = []
  private nextEpoch = 1
  private readonly now: () => number
  private readonly epoch: () => string

  constructor(private deps: HostDeps) {
    this.now = deps.now ?? Date.now
    this.epoch = deps.epoch ?? (() => `${Date.now().toString(36)}-${this.nextEpoch++}`)
    // The window's level is remembered from the app's start, on or off: turning remote control on later must not
    // forget a stricter level the window already sent.
    deps.hub.on('sent', (_key, cmd, r) => {
      const level = cmd.type === 'prompt' && typeof cmd.message === 'string' && handled(r) ? LEVEL.exec(cmd.message)?.[1] : undefined
      if (isLevel(level)) this.seenLevel = level
    })
  }

  /** The window's saved level, from the window itself; it wins over any level seen on its way to a session. */
  setLevel(level: unknown): void {
    if (!isLevel(level)) throw new Error(`A permission level is one of: ${PERMISSION_LEVELS.join(', ')}.`)
    this.toldLevel = level
  }

  /** What a session the phone opens gets: never looser than the window's, so read-only until main has heard one. */
  private phoneLevel(): PermissionLevel {
    return this.toldLevel ?? this.seenLevel ?? 'read-only'
  }

  /** Remote control turned on: every open session gets a projection, and so does every one opened from now on. */
  start(): void {
    const on = <K extends keyof HubEvents>(name: K, fn: (...args: HubEvents[K]) => void): void => {
      this.deps.hub.on(name, fn as never)
      this.off.push(() => this.deps.hub.off(name, fn as never))
    }
    on('opened', (key) => this.attach(key))
    on('event', (key, e) => this.onEvent(key, e))
    on('exit', (key, info) => this.onExit(key, info))
    on('closed', (key) => this.onClosed(key))
    on('sent', (key, cmd, r) => this.onSent(key, cmd, r))
    on('answered', (key, id) => this.settled(key, id))
    for (const key of this.deps.keys()) this.attach(key)
  }

  /** Remote control turned off: projections and feeds go; open sessions stay open. */
  stop(): void {
    for (const off of this.off.splice(0)) off()
    for (const l of this.live.values()) this.forget(l)
    this.live.clear()
    clearTimeout(this.sessionsTimer)
    this.sessionsTimer = undefined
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
      buffer: [],
      ready: Promise.resolve(),
      gate: Promise.resolve(),
      updatedAt: this.now(),
      timers: new Set()
    }
    this.live.set(key, l)
    l.ready = this.build(l)
    this.sessionsChanged()
  }

  /** get_messages marks where its snapshot ends among the events; get_state after it is at least as new. */
  private async build(l: Live): Promise<void> {
    let mark = -1
    const messages = await l.pi.send<{ messages?: unknown[] }>({ type: 'get_messages' }, () => (mark = l.buffer?.length ?? 0)).catch(() => undefined)
    const state = await l.pi.send<Record<string, unknown>>({ type: 'get_state' }).catch(() => undefined)
    if (this.live.get(l.key) !== l) return
    const st = state?.ok && isObj(state.data) ? state.data : {}
    this.linkFile(l, typeof st.sessionFile === 'string' ? st.sessionFile : undefined)
    l.projection = new Projection({
      cwd: l.cwd,
      home: this.deps.home,
      messages: messages?.ok && Array.isArray(messages.data?.messages) ? messages.data.messages : [],
      state: st,
      modelOf: (m) => this.models.remote(m)
    })
    l.feed = new Feed({ session: l.remoteId, epoch: this.epoch(), emit: (json) => this.toWatchers(l.remoteId, json) })
    const later = (l.buffer ?? []).slice(mark < 0 ? 0 : mark)
    l.buffer = undefined
    for (const e of later) this.apply(l, e)
    if (l.exit) l.feed.push(l.projection.exit(l.exit, this.now()))
    this.sessionsChanged()
  }

  private linkFile(l: Live, file: string | undefined): void {
    if (!file || l.sessionFile === file) return
    l.sessionFile = file
    const known = this.sessionIds.idOf(`file:${file}`)
    if (known && known !== l.remoteId) {
      // The phone knew this session from disk before it opened: one id for both.
      this.sessionIds.alias(`key:${l.key}`, known)
      l.remoteId = known
    } else {
      this.sessionIds.alias(`file:${file}`, l.remoteId)
    }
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
    if (e.type === 'extension_ui_request' && typeof e.id === 'string' && typeof e.timeout === 'number' && e.timeout > 0) {
      // Pi settles a dialog with a timeout on its own; it is gone on the phone then too.
      const id = e.id
      const t = setTimeout(() => {
        l.timers.delete(t)
        this.settled(l.key, id)
      }, e.timeout)
      l.timers.add(t)
    }
    if (e.type === 'agent_settled') {
      this.disk = undefined
      void l.pi.send<{ sessionFile?: string }>({ type: 'get_state' }).then(
        (r) => {
          if (r.ok && typeof r.data?.sessionFile === 'string') this.linkFile(l, r.data.sessionFile)
          this.sessionsChanged()
        },
        () => {}
      )
    }
    this.sessionsChanged()
  }

  private onExit(key: SessionKey, info: ExitInfo): void {
    const l = this.live.get(key)
    if (!l) return
    l.exit = info
    if (l.projection && l.feed) l.feed.push(l.projection.exit(info, this.now()))
    const tail = info.stderrTail.trim().split('\n').pop()?.trim()
    this.ended(l, `Pi stopped (code ${info.code ?? 'none'}).${tail ? ` ${scrub(tail, this.deps.home)}` : ''}`)
    this.sessionsChanged()
  }

  private onClosed(key: SessionKey): void {
    const l = this.live.get(key)
    if (!l) return
    this.live.delete(key)
    this.forget(l)
    if (!l.exit) this.ended(l, 'The session was closed on the computer.')
    this.disk = undefined
    this.sessionsChanged()
  }

  private forget(l: Live): void {
    l.feed?.stop()
    for (const t of l.timers) clearTimeout(t)
    l.timers.clear()
  }

  private ended(l: Live, message: string): void {
    const push: RemotePush = { t: 'ended', session: l.remoteId, message }
    for (const c of this.deps.connections()) {
      if (c.watching !== l.remoteId) continue
      c.watching = undefined
      c.push(JSON.stringify(push))
    }
  }

  /** Models the window sets (Pi doesn't announce them). */
  private onSent(key: SessionKey, cmd: RpcCommandInput, r: RpcResult<unknown>): void {
    if (!r.ok) return
    if (cmd.type === 'set_model') {
      const l = this.live.get(key)
      if (l?.projection && l.feed) l.feed.push(l.projection.modelChanged(r.data))
    }
  }

  /** A dialog was answered (or Pi settled it): gone on the phone. */
  private settled(key: SessionKey, piId: string): void {
    const l = this.live.get(key)
    if (l?.projection && l.feed) l.feed.push(l.projection.dialogAnswered(piId))
    this.sessionsChanged()
  }

  private toWatchers(remoteId: string, json: string): void {
    for (const c of this.deps.connections()) if (c.watching === remoteId) c.push(json)
  }

  // ---- The sessions list

  private async diskList(fresh = false): Promise<SessionSummary[]> {
    if (!fresh && this.disk && this.now() - this.disk.at < DISK_MS) return this.disk.list
    const r = await this.deps.listSessions().catch(() => ({ sessions: [], unreadable: 0 }))
    this.disk = { at: this.now(), list: r.sessions }
    for (const s of r.sessions) this.diskById.set(this.sessionIds.id(`file:${s.file}`, true), s)
    return r.sessions
  }

  private sessionList(disk: SessionSummary[]): RemoteSession[] {
    const out = new Map<string, RemoteSession>()
    for (const s of disk) {
      const id = this.sessionIds.id(`file:${s.file}`, true)
      out.set(id, { id, title: s.name || s.firstPrompt || 'New session', folder: basename(s.cwd) || s.cwd, updatedAt: Math.round(s.updatedAt), open: false, status: 'idle', waiting: 0 })
    }
    for (const l of this.live.values()) {
      const p = l.projection
      const prev = out.get(l.remoteId)
      const open = !l.exit
      const sum = p?.summary()
      const s: RemoteSession = {
        id: l.remoteId,
        title: p?.state().title ?? prev?.title ?? 'New session',
        folder: p?.folder() ?? (basename(l.cwd) || l.cwd),
        updatedAt: Math.round(Math.max(prev?.updatedAt ?? 0, l.updatedAt)),
        open,
        status: open ? (sum?.status ?? 'idle') : 'idle',
        waiting: open ? (sum?.waiting ?? 0) : 0
      }
      if (open && sum?.activity) s.activity = sum.activity
      out.set(l.remoteId, s)
    }
    return [...out.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SESSIONS)
  }

  /** Pushes the list to every connection that asked for it, when it differs from what that connection has. */
  sessionsChanged(): void {
    if (this.sessionsTimer) return
    this.sessionsTimer = setTimeout(() => {
      this.sessionsTimer = undefined
      void this.diskList().then((disk) => {
        const json = JSON.stringify({ t: 'sessions', sessions: this.sessionList(disk) } satisfies RemotePush)
        for (const c of this.deps.connections()) {
          if (!c.wantsSessions || this.lastSessions.get(c) === json) continue
          this.lastSessions.set(c, json)
          c.push(json)
        }
      })
    }, SESSIONS_MS)
  }

  /** A connection that fell behind has drained: it gets the list and its session afresh. */
  caughtUp(c: Connection): void {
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
    l.feed.flush()
    const snap = l.projection.snapshot()
    const push: RemotePush = { t: 'snapshot', session: l.remoteId, epoch: l.feed.epoch, seq: l.feed.seq, ...snap }
    c.push(JSON.stringify(push))
  }

  // ---- Opening for the phone

  /** The open session with this id; opened through the window's open path when it isn't, and ready for the phone. */
  private async ensureOpen(id: string): Promise<Live> {
    let l = this.byRemote(id)
    if (!l) {
      let sum = this.diskById.get(id)
      if (!sum) {
        await this.diskList(true)
        sum = this.diskById.get(id)
      }
      if (!sum) throw new RemoteError('not-found', 'This session is no longer on the computer.')
      const s = sum
      l = [...this.live.values()].find((x) => x.sessionFile === s.file && !x.exit)
      if (!l) l = await this.openForPhone(s.file, { cwd: s.cwd, sessionFile: s.file })
    }
    await l.ready
    await l.gate
    if (l.exit || this.live.get(l.key) !== l) throw new RemoteError('not-found', 'This session has ended.')
    return l
  }

  private openForPhone(once: string, opts: OpenOptions): Promise<Live> {
    let p = this.opening.get(once)
    if (!p) {
      p = this.doOpen(opts).finally(() => this.opening.delete(once))
      this.opening.set(once, p)
    }
    return p
  }

  private async doOpen(opts: OpenOptions): Promise<Live> {
    if (!this.deps.isFolder(opts.cwd)) throw new RemoteError('not-found', 'That folder is no longer on the computer.')
    let gate: { resolve: () => void; reject: (e: unknown) => void } | undefined
    let opened: Live | undefined
    try {
      await this.deps.open(opts, (key) => {
        // Synchronously, right after the open path registered the session: nothing from the phone gets in first.
        opened = this.live.get(key)
        if (opened) {
          // The phone's id for this session is the one it asked for, from the first moment.
          this.linkFile(opened, opts.sessionFile)
          opened.gate = new Promise<void>((resolve, reject) => (gate = { resolve, reject }))
          opened.gate.catch(() => {})
        }
        this.deps.window.opened({ key, cwd: opts.cwd, sessionFile: opts.sessionFile })
      })
    } catch (e) {
      throw new RemoteError('failed', `Pi couldn't start: ${scrub(e instanceof Error ? e.message : String(e), this.deps.home)}`)
    }
    const l = opened
    if (!l) throw new RemoteError('failed', 'Remote control was turned off.')
    // The window's permission level before anything from the phone, and again if it changed while Pi took it.
    let applied: PermissionLevel | undefined
    while (applied !== this.phoneLevel()) {
      applied = this.phoneLevel()
      const r = await l.pi.send({ type: 'prompt', message: `/opm-permissions ${applied}` }).catch((e: unknown) => ({ ok: false as const, error: String(e) }))
      if (!handled(r)) {
        const err = new RemoteError('failed', "The session couldn't take the computer's permission level, so it was closed.")
        gate?.reject(err)
        await this.deps.close(l.key).catch(() => {})
        throw err
      }
    }
    gate?.resolve()
    return l
  }

  // ---- Requests

  async handle(c: Connection, req: RemoteRequest): Promise<unknown> {
    switch (req.t) {
      case 'sessions': {
        c.wantsSessions = true
        const sessions = this.sessionList(await this.diskList())
        this.lastSessions.set(c, JSON.stringify({ t: 'sessions', sessions } satisfies RemotePush))
        return { sessions }
      }
      case 'folders':
        return { folders: await this.folders() }
      case 'models':
        return this.listModels(c)
      case 'start':
        return this.startSession(req.folder, req.model)
      case 'watch': {
        const l = await this.ensureOpen(req.session)
        return new ThenReply({}, () => {
          if (!l.feed || l.exit) return
          c.watching = l.remoteId
          l.feed.flush()
          const missed = l.feed.since(req.epoch, req.after)
          if (missed) for (const json of missed) c.push(json)
          else this.sendSnapshot(c, l)
        })
      }
      case 'unwatch':
        c.watching = undefined
        return {}
      case 'history': {
        const l = this.openOnly(req.session)
        await l.ready
        const h = l.projection?.history(req.before)
        if (!h) throw new RemoteError('not-found', 'That part of the conversation is no longer there.')
        return h
      }
      case 'send':
        return this.send(req)
      case 'stop': {
        const l = await this.ready(req.session)
        await l.pi.send({ type: 'clear_queue' })
        const r = await l.pi.send({ type: 'abort' })
        if (!r.ok) throw new RemoteError('failed', scrub(r.error, this.deps.home))
        return {}
      }
      case 'setModel': {
        const l = await this.ready(req.session)
        const m = this.models.pi(req.model)
        if (!m) throw new RemoteError('not-found', 'That model is not on the computer.')
        const r = await l.pi.send({ type: 'set_model', provider: m.provider, modelId: m.id })
        if (!r.ok) throw new RemoteError('failed', scrub(r.error, this.deps.home))
        if (l.projection && l.feed) l.feed.push(l.projection.modelChanged(isPiModel(r.data) ? r.data : m))
        this.deps.window.model(l.key, r.data ?? m)
        return {}
      }
      case 'answer':
        return this.answer(req)
      case 'changes': {
        const l = this.openOnly(req.session)
        await l.ready
        return { files: l.projection?.changes() ?? [] }
      }
      case 'image': {
        const l = this.openOnly(req.session)
        await l.ready
        const img = l.projection?.image(req.image)
        if (!img) throw new RemoteError('not-found', 'That image is not in this session.')
        return img
      }
      default:
        throw new RemoteError('invalid', 'This computer does not know that request.')
    }
  }

  /** An open session, without opening it. */
  private openOnly(id: string): Live {
    const l = this.byRemote(id)
    if (!l) throw new RemoteError('not-found', "This session isn't open on the computer.")
    return l
  }

  private async ready(id: string): Promise<Live> {
    const l = this.openOnly(id)
    await l.ready
    await l.gate
    if (l.exit) throw new RemoteError('not-found', 'This session has ended.')
    return l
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
      const r = await asked.pi.send<{ models?: unknown[] }>({ type: 'get_available_models' }).catch(() => undefined)
      if (r?.ok && Array.isArray(r.data?.models)) list = r.data.models.filter(isPiModel)
    } else {
      list = await this.deps.fallbackModels().catch(() => [])
    }
    const models = list.map((m) => this.models.remote(m))
    const current = (watched ?? asked)?.projection?.state().model?.id
    return current ? { models, current } : { models }
  }

  private async startSession(folder: string, model: string | undefined): Promise<{ session: string }> {
    const cwd = this.folderIds.get(folder)
    if (!cwd || !this.deps.isFolder(cwd)) throw new RemoteError('not-found', 'That folder is no longer on the computer.')
    const m = model === undefined ? undefined : this.models.pi(model)
    if (model !== undefined && !m) throw new RemoteError('not-found', 'That model is not on the computer.')
    const l = await this.openForPhone(`new:${this.nextEpoch++}`, { cwd })
    await l.ready
    if (m) {
      const r = await l.pi.send({ type: 'set_model', provider: m.provider, modelId: m.id })
      if (!r.ok) {
        await this.deps.close(l.key).catch(() => {})
        throw new RemoteError('failed', `The model couldn't be chosen: ${scrub(r.error, this.deps.home)}`)
      }
      if (l.projection && l.feed) l.feed.push(l.projection.modelChanged(isPiModel(r.data) ? r.data : m))
      this.deps.window.model(l.key, r.data ?? m)
    }
    return { session: l.remoteId }
  }

  private async send(req: Extract<RemoteRequest, { t: 'send' }>): Promise<object> {
    if (isSlashCommand(req.text)) throw new RemoteError('invalid', SLASH_REFUSED)
    const images = req.images ?? []
    if (!req.text.trim() && !images.length) throw new RemoteError('invalid', 'The message is empty.')
    const l = await this.ready(req.session)
    if (images.length && l.projection?.state().model?.images === false) throw new RemoteError('invalid', "This model doesn't take images.")
    const type = req.mode === 'prompt' ? 'prompt' : req.mode === 'steer' ? 'steer' : 'follow_up'
    const cmd: RpcCommandInput = { type, message: req.text }
    if (images.length) cmd.images = images.map((i) => ({ type: 'image', data: i.data, mimeType: i.mimeType }))
    const r = await l.pi.send(cmd)
    if (!r.ok) throw new RemoteError('failed', scrub(r.error, this.deps.home))
    return {}
  }

  private async answer(req: Extract<RemoteRequest, { t: 'answer' }>): Promise<object> {
    const l = await this.ready(req.session)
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
