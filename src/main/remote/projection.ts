// The phone's view of one open session (ARCHITECTURE.md v13, Protocol: Projection). Built from Pi's `get_messages`
// and `get_state` when it starts, then from Pi's events. No I/O, no clock and no randomness: time comes in as `now`
// and ids from `newId`, so the same inputs always give the same items and ops, and tests can replay recorded runs step by step.
import {
  REMOTE_LIMITS,
  type RemoteDialog,
  type RemoteFileChange,
  type RemoteImageRef,
  type RemoteItem,
  type RemoteModel,
  type RemoteOp,
  type RemoteState,
  type RemoteStatus
} from '../../shared/remote'
import { countLines, editLines, editPath, groupChanges, type FileEdit } from './changes'
import { isPiModel, type PiModel } from './ids'

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const EXITED_MID_RUN = 'Pi exited before this finished.'
const STOPPED = 'Stopped.'
/** The requests that wait for an answer. */
export const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor'])

/** The text blocks of a message's content (a string, or blocks), joined with new lines. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => isObj(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

const lastChars = (s: string, n: number): string => (s.length > n ? s.slice(s.length - n) : s)
const oneLine = (s: string, max = 200): string => {
  const line = s.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A path as the phone shows it: relative inside the session folder, the home folder as ~, forward slashes. */
export function displayPath(path: string, cwd: string, home: string): string {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const p = norm(path)
  const fold = (s: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s)
  const root = norm(cwd)
  if (root && fold(p).startsWith(fold(root) + '/')) return p.slice(root.length + 1)
  const h = norm(home)
  if (h && (fold(p) === fold(h) || fold(p).startsWith(fold(h) + '/'))) return `~${p.slice(h.length)}`
  return p.replace(/^\.\//, '')
}

/** One line for a tool row: the path, command, pattern, query or URL. */
export function toolTitle(name: string, args: unknown, cwd: string, home: string): string {
  const a = isObj(args) ? args : {}
  const s = (k: string): string | undefined => str(a[k])
  const path = (k = 'path'): string | undefined => (s(k) ? displayPath(s(k)!, cwd, home) : undefined)
  let t: string | undefined
  switch (name) {
    case 'read':
    case 'edit':
    case 'write':
    case 'ls':
      t = path()
      break
    case 'bash':
      t = s('command')
      break
    case 'grep':
    case 'find':
      t = [s('pattern'), path()].filter(Boolean).join(' in ')
      break
    case 'web_search':
      t = s('query')
      break
    case 'web_fetch':
      t = s('url')
      break
    case 'subagent':
      t = s('task') ?? s('agent')
      break
    case 'todo':
      t = s('text') ?? s('action')
      break
    default:
      t = Object.values(a).find((v): v is string => typeof v === 'string')
  }
  return oneLine(t ?? '')
}

interface ToolRec {
  key: string
  name: string
  args: unknown
  /** `stopped`: it never got a result and never will. */
  state: 'running' | 'done' | 'error' | 'stopped'
  /** What the tool reported so far, or its result. */
  result?: unknown
  seconds?: number
  /** The output as the phone has it. */
  shown: string
}

interface DialogRec {
  piId: string
  dialog: RemoteDialog
}

export interface ProjectionInit {
  cwd: string
  home: string
  /** `get_messages` */
  messages: unknown[]
  /** `get_state` */
  state: unknown
  /** The phone's model for one of Pi's, with main's id. */
  modelOf: (m: PiModel) => RemoteModel
  /** A new id that names nothing else, now or later (dialogs and images). */
  newId: (prefix: string) => string
}

export interface Snapshot {
  state: RemoteState
  items: RemoteItem[]
  more: boolean
  dialogs: RemoteDialog[]
}

export class Projection {
  private list: RemoteItem[] = []
  private index = new Map<string, number>()
  private keys = new Map<string, string>()
  private nextItem = 1
  private tools = new Map<string, ToolRec>()
  /** The assistant message streaming now: its timestamp (unknown when it started before this projection) and blocks. */
  private streaming?: { tag: string; blocks: Map<number, string> }
  private nextTag = 1
  /** The tool calls of the last finished assistant message. */
  private lastCalls = new Set<string>()
  /** The user (or other non-assistant) message started but not ended. */
  private open?: { role: string; key: string }
  private thinkingStart = new Map<string, number>()
  private images = new Map<string, { data: string; mimeType: string }>()
  private dialogs = new Map<string, DialogRec>()
  /** Dialogs that were asked and are gone (answered here or on the computer, or no longer asked). */
  private gone = new Set<string>()
  private nextNote = 1
  private out: RemoteOp[] = []
  private name?: string
  private firstPrompt?: string
  private status: RemoteStatus = 'idle'
  private model?: RemoteModel
  private contextWindow?: number
  private contextUsed?: number
  private tps?: number
  private queue: RemoteState['queue'] = { steering: [], followUp: [] }
  private stateJson = ''
  private readonly cwd: string
  private readonly home: string
  private readonly modelOf: (m: PiModel) => RemoteModel
  private readonly newId: (prefix: string) => string

  constructor(init: ProjectionInit) {
    this.cwd = init.cwd
    this.home = init.home
    this.modelOf = init.modelOf
    this.newId = init.newId
    const st = isObj(init.state) ? init.state : {}
    this.name = str(st.sessionName)?.trim() || undefined
    this.status = st.isCompacting === true ? 'compacting' : st.isStreaming === true ? 'running' : 'idle'
    this.setPiModel(st.model)
    for (const m of init.messages) this.message(m, undefined)
    // Calls without a result, from a session whose Pi died or was stopped: only a run going on now can still end one.
    this.stopTools(this.status === 'idle' ? undefined : this.lastCalls)
    this.out = []
    this.stateJson = JSON.stringify(this.state())
  }

  // ---- Reading

  state(): RemoteState {
    const title = this.name ?? this.firstPrompt ?? 'New session'
    const s: RemoteState = { title, folder: this.folder(), status: this.status, queue: this.queue }
    if (this.model) s.model = this.model
    if (this.contextUsed !== undefined) s.contextUsed = this.contextUsed
    if (this.tps !== undefined) s.tokensPerSecond = this.tps
    return s
  }

  folder(): string {
    return this.cwd.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || this.cwd
  }

  /** Everything the phone needs to show the session: the last `snapshotItems` items. */
  snapshot(limit: number = REMOTE_LIMITS.snapshotItems): Snapshot {
    const items = this.list.slice(-limit)
    return { state: this.state(), items, more: this.list.length > items.length, dialogs: this.openDialogs() }
  }

  /** The items just before `before`, oldest first; undefined when there is no such item. */
  history(before: string, limit: number = REMOTE_LIMITS.snapshotItems): { items: RemoteItem[]; more: boolean } | undefined {
    const at = this.index.get(before)
    if (at === undefined) return undefined
    const from = Math.max(0, at - limit)
    return { items: this.list.slice(from, at), more: from > 0 }
  }

  items(): RemoteItem[] {
    return this.list.slice()
  }

  openDialogs(): RemoteDialog[] {
    return [...this.dialogs.values()].map((d) => d.dialog)
  }

  /** Pi's ids of the open dialogs. */
  openPiIds(): string[] {
    return [...this.dialogs.values()].map((d) => d.piId)
  }

  /** Pi's id for a dialog the phone names, while it is open. */
  dialogPiId(id: string): string | undefined {
    return this.dialogs.get(id)?.piId
  }

  /** The dialog's kind, so an answer can be checked against it. */
  dialogKind(id: string): RemoteDialog['kind'] | undefined {
    return this.dialogs.get(id)?.dialog.kind
  }

  wasDialog(id: string): boolean {
    return this.gone.has(id)
  }

  dialogOptions(id: string): string[] {
    const d = this.dialogs.get(id)?.dialog
    return d?.kind === 'select' ? d.options : []
  }

  image(id: string): { data: string; mimeType: string } | undefined {
    return this.images.get(id)
  }

  changes(): RemoteFileChange[] {
    const edits: FileEdit[] = []
    for (const t of this.tools.values()) {
      const item = this.keys.get(t.key)
      if (item && t.state === 'done') edits.push({ item, tool: t.name, args: t.args, result: t.result })
    }
    return groupChanges(edits, (p) => displayPath(p, this.cwd, this.home))
  }

  /** For the sessions list. */
  summary(): { status: RemoteStatus; waiting: number; activity?: string } {
    const first = this.dialogs.values().next().value
    let activity: string | undefined = first ? oneLine(first.dialog.title, 100) : undefined
    if (!activity) {
      for (const t of this.tools.values()) {
        if (t.state === 'running') activity = oneLine(toolTitle(t.name, t.args, this.cwd, this.home) || t.name, 100)
      }
    }
    return { status: this.status, waiting: this.dialogs.size, activity }
  }

  // ---- Changing: each returns the ops the phone applies, state last.

  apply(event: unknown, now: number): RemoteOp[] {
    if (isObj(event) && typeof event.type === 'string') this.event(event, now)
    return this.flush()
  }

  /** Pi exited: nothing is left running, and a note says why. */
  exit(info: { code: number | null; stderrTail: string }, now: number): RemoteOp[] {
    if (this.status !== 'exited') {
      this.endStreaming(now)
      for (const t of this.tools.values()) {
        if (t.state !== 'running') continue
        t.state = 'error'
        this.putTool(t, `${t.shown}${t.shown ? '\n' : ''}${EXITED_MID_RUN}`)
      }
      this.dropDialogs()
      const last = info.stderrTail.trim().split('\n').pop()?.trim()
      this.note(`Pi stopped (code ${info.code ?? 'none'}).${last ? ` ${scrub(last, this.home)}` : ''}`, 'error')
      this.status = 'exited'
    }
    return this.flush()
  }

  /** A dialog was answered here or on the computer: it is gone on both. Unknown ids change nothing. */
  dialogAnswered(piId: string): RemoteOp[] {
    for (const [id, d] of this.dialogs) if (d.piId === piId) this.dropDialog(id)
    return this.flush()
  }

  /** The model changed through set_model, which Pi doesn't announce as an event. */
  modelChanged(model: unknown): RemoteOp[] {
    this.setPiModel(model)
    return this.flush()
  }

  // ---- Internals

  private flush(): RemoteOp[] {
    const json = JSON.stringify(this.state())
    if (json !== this.stateJson) {
      this.stateJson = json
      this.out.push({ op: 'state', state: this.state() })
    }
    const ops = this.out
    this.out = []
    return ops
  }

  private setPiModel(m: unknown): void {
    if (!isPiModel(m)) return
    this.model = this.modelOf(m)
    this.contextWindow = num(m.contextWindow) ?? this.contextWindow
  }

  private idFor(key: string): string {
    let id = this.keys.get(key)
    if (!id) this.keys.set(key, (id = `i-${this.nextItem++}`))
    return id
  }

  private put(item: RemoteItem): void {
    const at = this.index.get(item.id)
    if (at === undefined) {
      this.index.set(item.id, this.list.length)
      this.list.push(item)
    } else {
      this.list[at] = item
    }
    this.out.push({ op: 'put', item })
  }

  private get(key: string): RemoteItem | undefined {
    const id = this.keys.get(key)
    const at = id === undefined ? undefined : this.index.get(id)
    return at === undefined ? undefined : this.list[at]
  }

  private drop(key: string): void {
    const id = this.keys.get(key)
    const at = id === undefined ? undefined : this.index.get(id)
    if (id === undefined || at === undefined) return
    this.list.splice(at, 1)
    this.index.delete(id)
    for (let i = at; i < this.list.length; i++) this.index.set(this.list[i].id, i)
    this.out.push({ op: 'drop', id })
  }

  /** Adds to a text or thinking item. Items are never changed in place: the ops already sent hold the old ones. */
  private append(key: string, text: string): void {
    const item = this.get(key)
    if (!item || !text) return
    const at = this.index.get(item.id)!
    if (item.kind === 'text') this.list[at] = { ...item, markdown: item.markdown + text }
    else if (item.kind === 'thinking') this.list[at] = { ...item, text: item.text + text }
    else return
    this.out.push({ op: 'append', id: item.id, text })
  }

  private note(text: string, tone: 'info' | 'error', key = `n:${this.nextNote++}`): void {
    this.put({ id: this.idFor(key), kind: 'note', text, tone })
  }

  private event(e: Rec, now: number): void {
    const live = (s: RemoteStatus): RemoteStatus => (this.status === 'exited' ? 'exited' : s)
    switch (e.type) {
      case 'agent_start':
        this.status = live('running')
        return
      case 'agent_settled':
        this.status = live('idle')
        this.stopTools()
        this.dropDialogs() // as the window does: a dialog left open when the run ends is not answered any more
        return
      case 'message_start':
        if (isObj(e.message)) this.messageStart(e.message, now)
        return
      case 'message_update':
        if (isObj(e.assistantMessageEvent)) this.update(e.assistantMessageEvent, now)
        return
      case 'message_end':
        this.message(e.message, now)
        return
      case 'tool_execution_start':
      case 'tool_execution_update':
      case 'tool_execution_end':
        this.toolEvent(e)
        return
      case 'queue_update':
        this.queue = {
          steering: Array.isArray(e.steering) ? e.steering.filter((s): s is string => typeof s === 'string') : [],
          followUp: Array.isArray(e.followUp) ? e.followUp.filter((s): s is string => typeof s === 'string') : []
        }
        return
      case 'session_info_changed':
        this.name = str(e.name)?.trim() || undefined
        return
      case 'compaction_start':
        this.status = live('compacting')
        return
      case 'compaction_end': {
        const manual = e.reason === 'manual' && e.willRetry !== true
        this.status = live(manual ? 'idle' : 'running')
        const error = str(e.errorMessage)
        if (error) this.note(`Compaction failed: ${scrub(error, this.home)}`, 'error')
        else if (isObj(e.result)) this.note('Compacted the conversation.', 'info')
        return
      }
      case 'auto_retry_start':
        this.status = live('retrying')
        return
      case 'auto_retry_end':
        this.status = live('running')
        if (e.success !== true) this.note(`Retrying failed: ${scrub(str(e.finalError) ?? 'unknown error', this.home)}`, 'error')
        return
      case 'extension_ui_request':
        this.uiRequest(e)
        return
    }
  }

  private messageStart(m: Rec, now: number): void {
    if (m.role === 'assistant') {
      this.endStreaming(now)
      const ts = num(m.timestamp)
      this.streaming = { tag: ts === undefined ? `live${this.nextTag++}` : String(ts), blocks: new Map() }
      if (Array.isArray(m.content)) m.content.forEach((b, i) => this.block(i, b, 'start'))
      return
    }
    if (m.role === 'user') {
      const key = `u:${this.nextItem}`
      this.open = { role: 'user', key }
      this.putUser(key, m)
    }
  }

  /** A finished message: from message_end, or from get_messages when the projection starts (`now` undefined). */
  private message(raw: unknown, now: number | undefined): void {
    if (!isObj(raw)) return
    const m = raw
    switch (m.role) {
      case 'user': {
        const key = this.open?.role === 'user' ? this.open.key : `u:${this.nextItem}`
        this.open = undefined
        this.putUser(key, m)
        return
      }
      case 'assistant':
        this.assistant(m, now)
        return
      case 'toolResult': {
        const id = str(m.toolCallId)
        if (!id) return
        const t = this.tool(id, str(m.toolName) ?? 'tool', undefined)
        if (t.state === 'running' || t.state === 'stopped' || t.result === undefined) {
          t.result = { content: m.content, details: m.details }
          t.state = m.isError === true ? 'error' : 'done'
        }
        this.putTool(t)
        return
      }
      case 'bashExecution': {
        const ts = num(m.timestamp) ?? this.nextItem
        const t = this.tool(`bash:${ts}`, 'bash', { command: str(m.command) ?? '' })
        t.result = { content: [{ type: 'text', text: str(m.output) ?? '' }] }
        t.state = m.cancelled === true || (num(m.exitCode) ?? 0) !== 0 ? 'error' : 'done'
        this.putTool(t)
        return
      }
      case 'custom': {
        if (m.display !== true) return
        const text = contentText(m.content).trim()
        if (text) this.note(text, 'info')
        return
      }
      case 'compactionSummary':
      case 'branchSummary':
        this.note(m.role === 'compactionSummary' ? 'Compacted the conversation.' : 'Summarized another branch.', 'info')
        return
    }
  }

  private putUser(key: string, m: Rec): void {
    const text = contentText(m.content)
    if (!this.firstPrompt && text.trim()) this.firstPrompt = oneLine(text, 120)
    const prev = this.get(key)
    let images: RemoteImageRef[] = prev?.kind === 'user' ? prev.images : []
    if (!prev && Array.isArray(m.content)) {
      images = m.content.flatMap((b): RemoteImageRef[] => {
        if (!isObj(b) || b.type !== 'image' || typeof b.data !== 'string' || typeof b.mimeType !== 'string') return []
        const id = this.newId('img-')
        this.images.set(id, { data: b.data, mimeType: b.mimeType })
        return [{ id, mimeType: b.mimeType }]
      })
    }
    if (prev?.kind === 'user' && prev.text === text) return
    this.put({ id: this.idFor(key), kind: 'user', text, images })
  }

  private blockKey(i: number, b?: unknown): string {
    if (isObj(b) && b.type === 'toolCall' && typeof b.id === 'string') return `t:${b.id}`
    return `a:${this.streaming?.tag}:${i}`
  }

  /** A content block of the streaming message, at its start or with its final content. */
  private block(i: number, b: unknown, phase: 'start' | 'end'): void {
    if (!isObj(b) || !this.streaming) return
    const key = this.blockKey(i, b)
    this.streaming.blocks.set(i, key)
    if (b.type === 'text') {
      const markdown = str(b.text) ?? ''
      const cur = this.get(key)
      if (cur?.kind !== 'text' || cur.markdown !== markdown) this.put({ id: this.idFor(key), kind: 'text', markdown })
    } else if (b.type === 'thinking') {
      const text = str(b.thinking) ?? ''
      const cur = this.get(key)
      const seconds = cur?.kind === 'thinking' ? cur.seconds : undefined
      if (cur?.kind !== 'thinking' || cur.text !== text) this.put({ id: this.idFor(key), kind: 'thinking', text, ...(seconds === undefined ? {} : { seconds }) })
    } else if (b.type === 'toolCall' && typeof b.id === 'string') {
      const t = this.tool(b.id, str(b.name) ?? 'tool', b.arguments)
      if (phase === 'end' || b.arguments !== undefined) t.args = b.arguments ?? t.args
      this.putTool(t)
    }
  }

  private update(ev: Rec, now: number): void {
    const i = num(ev.contentIndex)
    if (i === undefined) return
    // Started before this projection did (or its message_start was lost): it streams under a tag of its own.
    this.streaming ??= { tag: `live${this.nextTag++}`, blocks: new Map() }
    const key = (): string => this.streaming!.blocks.get(i) ?? this.blockKey(i)
    switch (ev.type) {
      case 'text_start':
        this.block(i, { type: 'text', text: '' }, 'start')
        return
      case 'text_delta':
        if (this.get(key())?.kind !== 'text') this.block(i, { type: 'text', text: '' }, 'start')
        this.append(key(), str(ev.delta) ?? '')
        return
      case 'text_end':
        this.block(i, { type: 'text', text: str(ev.content) ?? '' }, 'end')
        return
      case 'thinking_start':
        this.block(i, { type: 'thinking', thinking: '' }, 'start')
        this.thinkingStart.set(key(), now)
        return
      case 'thinking_delta':
        if (this.get(key())?.kind !== 'thinking') this.block(i, { type: 'thinking', thinking: '' }, 'start')
        this.append(key(), str(ev.delta) ?? '')
        return
      case 'thinking_end': {
        const k = key()
        this.block(i, { type: 'thinking', thinking: str(ev.content) ?? '' }, 'end')
        const start = this.thinkingStart.get(k)
        const cur = this.get(k)
        if (start !== undefined && cur?.kind === 'thinking') {
          this.thinkingStart.delete(k)
          this.put({ ...cur, seconds: Math.round((now - start) / 100) / 10 })
        }
        return
      }
      case 'toolcall_start':
        if (typeof ev.id === 'string') this.block(i, { type: 'toolCall', id: ev.id, name: ev.toolName }, 'start')
        return
      case 'toolcall_end':
        if (isObj(ev.toolCall)) this.block(i, { ...ev.toolCall, type: 'toolCall' }, 'end')
        return
    }
  }

  /** The authoritative assistant message: its blocks keep the ids they streamed under. */
  private assistant(m: Rec, now: number | undefined): void {
    const ts = num(m.timestamp)
    const streamed = this.streaming
    const tag = ts === undefined ? `m${this.nextTag++}` : String(ts)
    const content = Array.isArray(m.content) ? m.content : []
    this.streaming = { tag, blocks: new Map() }
    // Blocks that streamed under a placeholder tag take their final key, and keep their id.
    if (streamed) {
      for (const [i, oldKey] of streamed.blocks) {
        const newKey = this.blockKey(i, content[i])
        if (i >= content.length) {
          this.drop(oldKey)
          continue
        }
        const id = this.keys.get(oldKey)
        if (oldKey !== newKey && id && !this.keys.has(newKey)) {
          this.keys.delete(oldKey)
          this.keys.set(newKey, id)
          const started = this.thinkingStart.get(oldKey)
          if (started !== undefined) this.thinkingStart.set(newKey, started)
        }
      }
    }
    content.forEach((b, i) => this.block(i, b, 'end'))
    this.streaming = undefined
    this.lastCalls = new Set(content.flatMap((b) => (isObj(b) && b.type === 'toolCall' && typeof b.id === 'string' ? [b.id] : [])))
    const stop = m.stopReason
    // Pi runs no call of a message that was stopped or failed; those that streamed end with it.
    if (stop === 'error' || stop === 'aborted') this.stopTools()
    if (stop === 'error') this.note(scrub(str(m.errorMessage) ?? 'The model returned an error.', this.home), 'error', `a:${tag}:end`)
    else if (stop === 'aborted') this.note('Stopped.', 'info', `a:${tag}:end`)
    else if (stop === 'length') this.note('The reply reached its length limit.', 'info', `a:${tag}:end`)
    if (typeof m.provider === 'string' && typeof m.model === 'string') {
      // The message names the model that answered; the registry keeps the name and image support Pi gave for it.
      const answered = this.modelOf({ provider: m.provider, id: m.model })
      if (answered.id !== this.model?.id) this.model = answered
    }
    const usage = isObj(m.usage) ? m.usage : undefined
    if (now !== undefined && usage) {
      const tokens = num(usage.totalTokens) ?? 0
      if (this.contextWindow && tokens > 0) this.contextUsed = Math.min(1, Math.round((tokens / this.contextWindow) * 100) / 100)
      const output = num(usage.output) ?? 0
      const seconds = ts === undefined ? 0 : (now - ts) / 1000
      if (output > 0 && seconds > 0) this.tps = Math.round((output / seconds) * 10) / 10
    }
  }

  /** The streaming message ended without its message_end (Pi exited, or a new message began). */
  private endStreaming(now: number): void {
    const s = this.streaming
    if (!s) return
    this.streaming = undefined
    for (const key of s.blocks.values()) {
      const start = this.thinkingStart.get(key)
      const cur = this.get(key)
      if (start !== undefined && cur?.kind === 'thinking') this.put({ ...cur, seconds: Math.round((now - start) / 100) / 10 })
      this.thinkingStart.delete(key)
    }
  }

  private tool(id: string, name: string, args: unknown): ToolRec {
    let t = this.tools.get(id)
    if (!t) {
      t = { key: id.startsWith('bash:') ? id : `t:${id}`, name, args, state: 'running', shown: '' }
      this.tools.set(id, t)
    } else if (args !== undefined && t.args === undefined) {
      t.args = args
    }
    return t
  }

  /** Running calls end as stopped, except those named: nothing will report on them any more. */
  private stopTools(except?: Set<string>): void {
    for (const [id, t] of this.tools) {
      if (t.state !== 'running' || except?.has(id)) continue
      t.state = 'stopped'
      this.putTool(t)
    }
  }

  private toolEvent(e: Rec): void {
    const id = str(e.toolCallId)
    if (!id) return
    const t = this.tool(id, str(e.toolName) ?? 'tool', e.args)
    if (e.args !== undefined) t.args = e.args
    if (e.type === 'tool_execution_start') {
      t.state = 'running'
      this.putTool(t)
    } else if (e.type === 'tool_execution_update') {
      if (t.state !== 'running') return
      t.result = e.partialResult
      this.streamOutput(t)
    } else {
      t.result = e.result
      t.state = e.isError === true ? 'error' : 'done'
      const ms = num(e.durationMs)
      if (ms !== undefined) t.seconds = Math.round(ms / 100) / 10
      this.putTool(t)
    }
  }

  /** New output of a running tool: appended when it extends what the phone has and still fits, else put whole. */
  private streamOutput(t: ToolRec): void {
    const r = isObj(t.result) ? t.result : undefined
    const full = contentText(r?.content)
    if (full === t.shown) return
    const id = this.keys.get(t.key)
    const max = REMOTE_LIMITS.outputChars
    if (id && this.index.has(id) && full.startsWith(t.shown) && full.length <= max) {
      const add = full.slice(t.shown.length)
      const at = this.index.get(id)!
      const item = this.list[at]
      if (item.kind === 'tool') {
        this.list[at] = { ...item, output: full }
        t.shown = full
        this.out.push({ op: 'append', id, text: add })
        return
      }
    }
    this.putTool(t)
  }

  private outputOf(t: ToolRec): string {
    const r = isObj(t.result) ? t.result : undefined
    return lastChars(contentText(r?.content), REMOTE_LIMITS.outputChars)
  }

  private putTool(t: ToolRec, outputOverride?: string): void {
    const fileTool = t.name === 'edit' || t.name === 'write'
    let output = outputOverride ?? this.outputOf(t)
    if (fileTool && t.state === 'done' && outputOverride === undefined) output = ''
    // The protocol has no `stopped`: an error that says so, after the output so far.
    if (t.state === 'stopped') output += `${output ? '\n' : ''}${STOPPED}`
    output = lastChars(output, REMOTE_LIMITS.outputChars)
    const item: RemoteItem = {
      id: this.idFor(t.key),
      kind: 'tool',
      name: t.name,
      title: toolTitle(t.name, t.args, this.cwd, this.home),
      state: t.state === 'stopped' ? 'error' : t.state
    }
    if (t.seconds !== undefined) item.seconds = t.seconds
    if (output) item.output = output
    const path = editPath(t.args)
    if (fileTool && t.state === 'done' && path) {
      item.change = { path: displayPath(path, this.cwd, this.home), ...countLines(editLines({ tool: t.name, args: t.args, result: t.result })) }
    }
    t.shown = output
    this.put(item)
  }

  private uiRequest(e: Rec): void {
    const piId = str(e.id)
    const method = str(e.method)
    if (!piId || !method) return
    if (method === 'notify') {
      const message = str(e.message)
      if (message) this.note(message, e.notifyType === 'error' ? 'error' : 'info')
      return
    }
    if (!DIALOG_METHODS.has(method)) return
    for (const d of this.dialogs.values()) if (d.piId === piId) return
    const id = this.newId('d-')
    const title = str(e.title) ?? ''
    let dialog: RemoteDialog
    if (method === 'select') {
      const options = Array.isArray(e.options) ? e.options.filter((o): o is string => typeof o === 'string') : []
      dialog = { id, kind: 'select', title, options }
    } else if (method === 'confirm') {
      dialog = { id, kind: 'confirm', title, message: str(e.message) ?? '' }
    } else if (method === 'input') {
      const placeholder = str(e.placeholder)
      dialog = { id, kind: 'input', title, ...(placeholder === undefined ? {} : { placeholder }) }
    } else {
      const text = str(e.prefill)
      dialog = { id, kind: 'editor', title, ...(text === undefined ? {} : { text }) }
    }
    this.dialogs.set(id, { piId, dialog })
    this.out.push({ op: 'dialog', dialog })
  }

  private dropDialog(id: string): void {
    if (!this.dialogs.delete(id)) return
    this.gone.add(id)
    this.out.push({ op: 'dialogGone', id })
  }

  private dropDialogs(): void {
    for (const id of [...this.dialogs.keys()]) this.dropDialog(id)
  }
}

/** Pi's text as the phone may show it: one line, no stack, the home folder as ~, at most 300 characters. */
export function scrub(text: string, home: string): string {
  const first = text.split('\n').find((l) => l.trim())?.trim() ?? ''
  const h = home.replace(/[\\/]+$/, '')
  const out = h ? first.split(h).join('~') : first
  return out.length > 300 ? `${out.slice(0, 299)}…` : out
}

/** Applies ops the way the phone does: the reference the tests hold the projection to. */
export function applyOps(items: RemoteItem[], dialogs: RemoteDialog[], ops: RemoteOp[]): { items: RemoteItem[]; dialogs: RemoteDialog[]; state?: RemoteState } {
  let list = items.slice()
  let ds = dialogs.slice()
  let state: RemoteState | undefined
  for (const op of ops) {
    if (op.op === 'put') {
      const at = list.findIndex((i) => i.id === op.item.id)
      if (at === -1) list.push(op.item)
      else list[at] = op.item
    } else if (op.op === 'append') {
      list = list.map((i) => {
        if (i.id !== op.id) return i
        if (i.kind === 'text') return { ...i, markdown: i.markdown + op.text }
        if (i.kind === 'thinking') return { ...i, text: i.text + op.text }
        if (i.kind === 'tool') return { ...i, output: (i.output ?? '') + op.text }
        return i
      })
    } else if (op.op === 'drop') {
      list = list.filter((i) => i.id !== op.id)
    } else if (op.op === 'state') {
      state = op.state
    } else if (op.op === 'dialog') {
      ds = [...ds.filter((d) => d.id !== op.dialog.id), op.dialog]
    } else if (op.op === 'dialogGone') {
      ds = ds.filter((d) => d.id !== op.id)
    }
  }
  return { items: list, dialogs: ds, state }
}
