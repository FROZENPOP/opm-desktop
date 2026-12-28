import { create } from 'zustand'
import type { RpcSessionState } from '@earendil-works/pi-coding-agent'
import type {
  ExitInfo,
  OpenOptions,
  PiApi,
  PiEvent,
  RemoteOpenedSession,
  RpcCommandInput,
  RpcResult,
  SessionKey
} from '../../../shared/ipc'
import { leftoverNote } from '../../../shared/ipc'
import type { Draft } from '../features/chat/drafts'
import { TRASH } from '../platform'
import { levelCommand, levelRefusal, ranAsCommand, savedLevel } from './permission-level'
import { reduce, reduceExit } from './reduce'
import { emptySession, type ImageContent, type ModelInput, type SessionState, type UiMessage } from './types'
import { type Clear, WaitingLine, type Kind, type Waiting } from './waiting'

export * from './types'
export { reduce } from './reduce'

/** A model as Pi reports it (get_state, get_available_models). */
export type PiModel = NonNullable<RpcSessionState['model']>

type QueueData = { steering: string[]; followUp: string[] }

/** An event with the time (ms) it arrived. */
export interface QueuedEvent {
  key: SessionKey
  event: PiEvent
  at: number
}

/** The input kinds a model accepts, from Pi's model info (get_state, set_model); undefined when absent. */
export function modelInput(model: unknown): ModelInput[] | undefined {
  if (typeof model !== 'object' || model === null || !('input' in model) || !Array.isArray(model.input)) return undefined
  return model.input.filter((i): i is ModelInput => i === 'text' || i === 'image')
}
/** A command with its message, and `images` only when there are some. */
const withImages = (type: string, message: string, images?: ImageContent[]): RpcCommandInput =>
  images?.length ? { type, message, images } : { type, message }

export interface PiStore {
  sessions: Record<SessionKey, SessionState>
  activeKey?: SessionKey
  /** Errors that belong to no session (e.g. a folder that failed to open). */
  error?: string
  /** Counts openDiff calls (also repeats of the toolCallId already shown), so the shell can reopen the pane on each. */
  diffRequest: number
  /** Set while an `open` is pending (Pi is starting), cleared when it resolves or fails. */
  opening?: { cwd: string }
  /** Goes up whenever a new session opens or an empty one is reused, so the composer takes focus. */
  composerFocus: number
  /** Set once the launch auto-start has been tried; it never runs twice in one app run. */
  launched: boolean

  /**
   * At most one empty session (see isEmpty) exists: a new session in its folder reuses it; any other open closes
   * it first.
   */
  openSession(opts: OpenOptions): Promise<SessionKey | undefined>
  /** Closing an empty session also deletes the session file its Pi may have written. */
  closeSession(key: SessionKey): Promise<void>
  /** Main has closed this session's Pi already (it was archived, or deleted from the phone): it only leaves the window. */
  dropSession(key: SessionKey): void
  /** Switching away from an empty session closes it. */
  setActive(key: SessionKey | undefined): void
  /**
   * Once per app run, and only while the store holds no session: open one in `cwd` (the last folder), so the model
   * menu works before the first message. Resolves to the error when that open failed.
   */
  startAtLaunch(cwd: string): Promise<{ error: string } | undefined>
  /** Resolves when the open in progress (if any) has finished, whether it worked or not. */
  opened(): Promise<void>
  /** The composer says whether a session has unsent text or attachments; such a session is never empty. */
  setDraft(key: SessionKey, has: boolean): void
  /**
   * A session the phone opened, through main's same open path: it appears here without becoming the active one. Does
   * nothing for a key the store already holds.
   */
  adoptSession(s: RemoteOpenedSession): Promise<void>
  /** The phone chose this session's model; `model` is Pi's set_model answer. */
  adoptModel(key: SessionKey, model: unknown): void
  /**
   * The name this session's file has now, '' for none, as main tells it. When its Pi took a name and kept it, Pi has said
   * so itself, in order with newer names.
   */
  adoptName(key: SessionKey, name: string): void
  /** Main says that this session's Pi went on in the conversation of another file: that one is shown from now on. */
  wentOn(key: SessionKey, file: string): void
  /** Main says which folder this session's Pi runs in now; null when that isn't known. */
  setFolder(key: SessionKey, cwd: string | null): void
  /** Resolves false when Pi rejected the prompt (the error is in the session). */
  prompt(key: SessionKey, text: string, images?: ImageContent[]): Promise<boolean>
  /** Resolves false when Pi rejected it (the error is in the session). `draft`: what was in the box, for when it comes back. */
  steer(key: SessionKey, text: string, images?: ImageContent[], draft?: Draft): Promise<boolean>
  followUp(key: SessionKey, text: string, images?: ImageContent[], draft?: Draft): Promise<boolean>
  /**
   * Stop: clear_queue, then abort (Pi keeps the queue on abort). Resolves to the messages that waited, steering first,
   * without those Pi had taken up by then. A message still held back here (`holding`) isn't sent; with no run that is all.
   */
  abort(key: SessionKey): Promise<Draft[]>
  /**
   * Remove one queued message: the one at `index` of its kind, whose text is `text`. Pi can only clear the whole queue,
   * so this clears it and sends the others again. Resolves to the messages it could not send again.
   */
  removeQueued(key: SessionKey, kind: Kind, index: number, text: string): Promise<Draft[]>
  /** Show an edit/write tool call (by toolCallId) in the right pane of the active session. */
  openDiff(toolCallId: string): void
  closeDiff(): void
  setModel(key: SessionKey, provider: string, modelId: string): Promise<RpcResult<unknown>>
  setThinkingLevel(key: SessionKey, level: string): Promise<RpcResult<unknown>>
  listModels(key: SessionKey): Promise<RpcResult<{ models: PiModel[] }>>
  listThinkingLevels(key: SessionKey): Promise<RpcResult<{ levels: string[] }>>
  /**
   * Through main, which has the session's Pi do it while that runs and is still on this session, and otherwise writes the
   * file. Refused, with the reason, when Pi went on in another conversation meanwhile.
   */
  renameSession(key: SessionKey, name: string): Promise<RpcResult<unknown>>
  refreshState(key: SessionKey, withMessages?: boolean): Promise<void>
  /** Pi's compact, with `customInstructions` when given; the result line comes from compaction_end (see reduce). */
  compact(key: SessionKey, instructions?: string): Promise<RpcResult<unknown>>
  /**
   * Pi's fork at a user message's entry: Pi continues in a new session file holding the conversation before it. The
   * session's state and messages are then refreshed. Resolves to the message's text, or `cancelled`.
   */
  fork(key: SessionKey, entryId: string): Promise<RpcResult<{ text?: string; cancelled: boolean }>>
  /** Pi's clone: Pi continues in a copy of the session at the current point; then refreshed like fork. */
  clone(key: SessionKey): Promise<RpcResult<{ cancelled: boolean }>>
  /**
   * Restart the session's Pi on the same session file (a session with no messages starts afresh), so changed
   * instructions, extensions, skills and templates load. Resolves to the new key, or undefined if it failed to open
   * (the error is the store's). Throws, closing nothing, while another session is opening or the folder isn't known. `onKey` runs with the new
   * key before the session appears, so its composer can start with the old one's draft.
   */
  reload(key: SessionKey, onKey?: (key: SessionKey) => void): Promise<SessionKey | undefined>
  /**
   * Move a session to another folder: its Pi closes, the file is pointed at `cwd` and the session resumes there.
   * Resolves to the new key, or undefined when it couldn't reopen (the error is the store's). Throws, changing
   * nothing, while a run is going, another session is opening or the folder it is in isn't known. An empty session just becomes a new one in `cwd`.
   */
  moveSession(key: SessionKey, cwd: string): Promise<SessionKey | undefined>

  applyEvent(key: SessionKey, event: PiEvent): void
  /** Several events in one store update, in order, each reduced at its own arrival time (connectPi batches). */
  applyEvents(batch: QueuedEvent[]): void
  applyExit(key: SessionKey, info: ExitInfo): void
}

const api = (): PiApi => window.pi

/** A readable message, without Electron's "Error invoking remote method 'x': Error: " prefix. */
export function errorMessage(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  return text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
}

// Exits for keys the store doesn't hold: Pi died after main answered `open` but before openSession stored the
// session (openSession picks it up), or the exit of a session closeSession already removed (closeSession drops it).
const earlyExits = new Map<SessionKey, ExitInfo>()
// The same for the folder, which is another one than asked for when the session's file says so.
const earlyFolders = new Map<SessionKey, string | null>()

// Sessions opened without a session file, until their Pi goes on in another conversation by itself: only these can be
// empty (any other is the user's history).
const fresh = new Set<SessionKey>()
// Sessions whose messages were asked for (when, on `clock`) and haven't come, so that none shown says nothing yet.
const unread = new Map<SessionKey, number>()
// Sessions whose composer holds unsent text or attachments.
const drafted = new Set<SessionKey>()
// Folders the model asked to move a session to (the move_session tool); done once its run has ended.
const moves = new Map<SessionKey, string>()
// Model-requested moves run one after another, so a second never finds the first one's open in progress.
let moving: Promise<unknown> = Promise.resolve()
/** The folder a successful move_session result names (its details.moveTo). */
const moveTarget = (event: PiEvent): string | undefined => {
  if (event.type !== 'tool_execution_end' || !('toolName' in event) || event.toolName !== 'move_session') return undefined
  if (('isError' in event && event.isError) || !('result' in event)) return undefined
  const to = (event.result as { details?: { moveTo?: unknown } } | undefined)?.details?.moveTo
  return typeof to === 'string' ? to : undefined
}
/**
 * Sessions whose Pi may have lost the app's permission level: Fork, Clone and an extension's command can start Pi's
 * extensions again, and the level is then the permissions extension's own default. The value resolves to true once
 * the session has the saved level again; no message goes to the session before that. After a failure the next message
 * tries again first.
 */
const unlevelled = new Map<SessionKey, Promise<boolean>>()
// Which name is the newest: when each session's shown name was asked for, or told by Pi or the phone, on a clock that
// counts both. An answer to something asked before that is out of date. `file`: only that file is known to have the name.
const nameAt = new Map<SessionKey, { at: number; file?: string }>()
// The same for all that get_state tells.
const stateAt = new Map<SessionKey, number>()
let clock = 0
// A Fork or Clone under way, until the window shows the new file.
const goingOn = new Map<SessionKey, Promise<unknown>>()
// Meanwhile Pi was seen in another file. That is most likely the new one, but not when the Fork or Clone is cancelled.
const seenElsewhere = new Set<SessionKey>()

/** Told right before a session shows another conversation because its Pi went there by itself. `saved`: the one it leaves
 * can be opened again; a new one that nothing was said in can't. */
type SwitchListener = (s: SessionState, saved: boolean) => void
const switchListeners = new Set<SwitchListener>()
export function onSwitch(cb: SwitchListener): () => void {
  switchListeners.add(cb)
  return () => void switchListeners.delete(cb)
}
/** Where a session that is moved to another folder went on: in its file, or, a new one with nothing in it yet, as another
 * new session. Nowhere when no Pi would start again. */
export type Landed = { file: string } | { key: SessionKey } | undefined
/** Told right before a session is closed to be moved. Takes what was typed in it and not sent, and returns how to put
 * that where the session goes on; undefined when there is nothing. */
type MoveListener = (s: SessionState) => ((to: Landed) => void) | undefined
const moveListeners = new Set<MoveListener>()
export function onMove(cb: MoveListener): () => void {
  moveListeners.add(cb)
  return () => void moveListeners.delete(cb)
}
// What waits in each session's Pi, message by message.
const lines = new Map<SessionKey, WaitingLine>()
const lineOf = (key: SessionKey): WaitingLine => {
  let line = lines.get(key)
  if (!line) lines.set(key, (line = new WaitingLine()))
  return line
}
// Sessions that went on in another conversation with messages in Pi's queue, as they were, until Pi says whether it has
// any now. Pi drops the queue of the one it leaves, and says nothing of it. `other`: what it told since is no longer that.
const queued = new Map<SessionKey, { was: SessionState; line: WaitingLine; other?: boolean }>()
// Messages on their way to Pi, by how many.
const underway = new Map<SessionKey, number>()
// Messages that wait here for a Fork or Clone, or for the level: how to stop waiting.
const heldBack = new Map<SessionKey, Set<() => void>>()
// The removals of queued messages under way, one after the other, and Stops, which end them.
const removals = new Map<SessionKey, Promise<unknown>>()
// Pi hasn't answered this window's clear_queue yet. What it says of its queue is clear only if nothing else is asked of it
// meanwhile.
const clearing = new Map<SessionKey, Promise<unknown>>()
const stops = new Map<SessionKey, { count: number; done: Promise<unknown> }>()
const texts = (q: SessionState['queue']): string[] => [...q.steering, ...q.followUp]
const sameTexts = (a: SessionState['queue'], b: SessionState['queue']): boolean =>
  a.steering.length === b.steering.length && texts(a).length === texts(b).length && texts(a).every((t, i) => t === texts(b)[i])
/** Messages as they go back in a box, each once; one that isn't this window's is its text only. */
const drafts = (list: Waiting[]): Draft[] =>
  list.flatMap((w) => {
    if (w.back) return []
    w.back = true
    return [w.draft ?? { text: w.text, attachments: [] }]
  })
/** Told of messages that Pi had and lost: it went on elsewhere, or ended. `s`: the session as it was before that. */
type DroppedListener = (s: SessionState, messages: Draft[]) => void
const droppedListeners = new Set<DroppedListener>()
export function onDropped(cb: DroppedListener): () => void {
  droppedListeners.add(cb)
  return () => void droppedListeners.delete(cb)
}
const dropped = (s: SessionState, list: Waiting[]): void => {
  const back = drafts(list)
  if (back.length) for (const f of droppedListeners) f(s, back)
}
// The open in progress; opened() waits on it.
let pending: Promise<unknown> = Promise.resolve()

/** Nothing worth keeping: a new session with no messages (and none still to come), no draft, no run going and nothing queued. */
export const isEmpty = (s: SessionState): boolean =>
  fresh.has(s.key) &&
  !unread.has(s.key) &&
  !drafted.has(s.key) &&
  s.messages.length === 0 &&
  (s.status === 'idle' || s.status === 'exited') &&
  s.queue.steering.length === 0 &&
  s.queue.followUp.length === 0

const norm = (p: string): string => p.replace(/\//g, '\\').toLowerCase()

export const usePiStore = create<PiStore>()((set, get) => {
  const patch = (key: SessionKey, fn: (s: SessionState) => SessionState): void =>
    set((st) => {
      const s = st.sessions[key]
      if (!s) return st
      const next = fn(s)
      return next === s ? st : { sessions: { ...st.sessions, [key]: next } }
    })

  /** Set why an action failed: in `error`, or in `actionError` once exited, so the exit reason stays. */
  const fail = (key: SessionKey, message: string): void =>
    patch(key, (s) => (s.status === 'exited' ? { ...s, actionError: message } : { ...s, error: message }))

  /** Send a command; a failure lands in the session (see fail) instead of being thrown. `on`: the file it is for; when
   * another one is shown by then, the failure isn't of that one. */
  const send = async <T>(key: SessionKey, command: RpcCommandInput, on?: string): Promise<RpcResult<T>> => {
    const shown = switchesOf(key)
    let r: RpcResult<T>
    try {
      r = await (on === undefined ? api().send<T>(key, command) : api().send<T>(key, command, on))
    } catch (e) {
      r = { ok: false, error: errorMessage(e) }
    }
    if (!r.ok && (on === undefined || switchesOf(key) === shown)) fail(key, r.error)
    return r
  }

  /** Whether a name asked for (or told) at `at` is the newest so far. If so it must be shown: older ones are refused. */
  const isNewestName = (key: SessionKey, at: number, file?: string): boolean => {
    if (!get().sessions[key] || at < (nameAt.get(key)?.at ?? 0)) return false
    nameAt.set(key, { at, file })
    return true
  }

  /** Pi has said how many messages wait in its queue, after it went on elsewhere. */
  const settleQueue = (key: SessionKey, waiting: number): void => {
    const left = queued.get(key)
    if (!left) return
    const { was, line, other } = left
    queued.delete(key)
    // What the window last heard of the queue was of the new conversation already: that is still so.
    if (waiting > 0 && !other && !texts(get().sessions[key]?.queue ?? was.queue).length) {
      lineOf(key).goOnIn(line)
      lines.set(key, line)
      return patch(key, (s) => ({ ...s, queue: was.queue }))
    }
    dropped(was, line.held)
  }

  /** What waits in this session's Pi, as the window shows it. */
  const line = (key: SessionKey): WaitingLine => {
    const l = lineOf(key)
    const queue = get().sessions[key]?.queue
    if (queue && !sameTexts(queue, l.texts)) l.listed(queue)
    return l
  }
  /** Shows what waits by the window's own account: Pi's list can name another one, or lack one. */
  const showQueue = (key: SessionKey, l: WaitingLine): void => {
    if (lines.get(key) === l) patch(key, (s) => (sameTexts(s.queue, l.texts) ? s : { ...s, queue: l.texts }))
  }

  /** Its Pi has ended, or is about to: what this window had waiting goes back. */
  const ended = (key: SessionKey): void => {
    const s = get().sessions[key]
    if (!s) return
    const l = line(key)
    const mine = l.held.filter((w) => w.draft)
    if (!mine.length) return
    const rest = (kind: Kind): string[] => l.held.flatMap((w) => (w.kind === kind && !w.draft ? [w.text] : []))
    patch(key, (s) => ({ ...s, queue: { steering: rest('steering'), followUp: rest('followUp') } }))
    lines.delete(key)
    dropped(s, mine)
  }

  /** Pi went on in the conversation of another file by itself: nothing of the one before stays under it. */
  const switchTo = (key: SessionKey, file: string): void => {
    const s = get().sessions[key]
    if (!s) return
    const saved = s.sessionFile !== undefined && !(fresh.has(key) && s.messages.length === 0)
    for (const f of switchListeners) f(s, saved)
    fresh.delete(key)
    moves.delete(key) // asked for in the one before
    unread.set(key, ++clock)
    if (nameAt.get(key)?.file !== undefined) nameAt.delete(key)
    settleQueue(key, 0)
    const was = line(key)
    lines.delete(key)
    was.goOnIn(lineOf(key))
    if (was.held.length) queued.set(key, { was: s, line: was })
    patch(key, (s) => ({
      ...s,
      sessionFile: file,
      switches: (s.switches ?? 0) + 1,
      messages: [],
      tools: {},
      queue: { steering: [], followUp: [] },
      thinkingTimes: undefined,
      compaction: undefined,
      diffTarget: undefined,
      usage: undefined
    }))
    void relevel(key, Promise.resolve(true)) // Pi started its extensions again on the way
  }

  /** Take the session out of the window. */
  const forget = (key: SessionKey): void => {
    settleQueue(key, 0)
    for (const letGo of [...(heldBack.get(key) ?? [])]) letGo() // what waits here goes back, and is kept with its file
    seenElsewhere.delete(key)
    lines.delete(key)
    stops.delete(key)
    underway.delete(key)
    fresh.delete(key)
    drafted.delete(key)
    moves.delete(key)
    unlevelled.delete(key)
    nameAt.delete(key)
    stateAt.delete(key)
    unread.delete(key)
    set((st) => {
      const sessions = { ...st.sessions }
      delete sessions[key]
      return { sessions, activeKey: st.activeKey === key ? undefined : st.activeKey }
    })
  }

  /** Give the session the saved level; false when it didn't take it (why is in the session). */
  const sendLevel = async (key: SessionKey): Promise<boolean> => {
    const level = savedLevel()
    let refusal: string | undefined
    try {
      refusal = levelRefusal(await api().send(key, levelCommand(level)))
    } catch (e) {
      refusal = errorMessage(e)
    }
    if (refusal === undefined) return true
    fail(key, `This session didn't take the permission level "${level}", so no message is sent to it: ${refusal}`)
    return false
  }

  /** Hold this session's messages until `work` is done and, if `work` says the level may be lost, sent again. */
  const relevel = (key: SessionKey, work: Promise<boolean>): Promise<boolean> => {
    const p: Promise<boolean> = work
      .then((lost) => !lost || sendLevel(key))
      .then((ok) => {
        if (ok && unlevelled.get(key) === p) unlevelled.delete(key)
        return ok
      })
    unlevelled.set(key, p)
    return p
  }

  /** Before a message: true when the session has the app's level. */
  const levelled = async (key: SessionKey): Promise<boolean> => {
    const waiting = unlevelled.get(key)
    if (!waiting || (await waiting)) return true
    // It failed. One retry, shared by everything that waits.
    return unlevelled.get(key) === waiting ? relevel(key, Promise.resolve(true)) : levelled(key)
  }

  /** How often Pi went on elsewhere: the same number, the same conversation. */
  const switchesOf = (key: SessionKey): number => get().sessions[key]?.switches ?? 0

  /** Holds a message back while a Fork or Clone, or the level, is under way. False when it can't go, or no longer has to:
   * the owner stops the wait, which may have no end, as Pi may never answer. */
  const readyFor = async (key: SessionKey): Promise<boolean> => {
    const ready = async (): Promise<boolean> => {
      // A Fork or Clone of ours: it is for the new file, which the window knows only at the end of that.
      while (goingOn.has(key) || unlevelled.has(key)) {
        const under = goingOn.get(key)
        if (under) await under
        else if (!(await levelled(key))) return false
      }
      return true
    }
    let letGo = (): void => {}
    const stopped = new Promise<false>((r) => (letGo = () => r(false)))
    const held = heldBack.get(key) ?? new Set()
    heldBack.set(key, held.add(letGo))
    patch(key, (s) => ({ ...s, holding: true }))
    const ok = await Promise.race([ready(), stopped])
    held.delete(letGo)
    if (!held.size) {
      if (heldBack.get(key) === held) heldBack.delete(key)
      patch(key, (s) => ({ ...s, holding: undefined }))
    }
    return ok
  }

  /** A message for the model (prompt, steer, follow_up), never sent to a session that lost the app's level, nor to another
   * conversation than the one it was written in (`on`, by switchesOf). */
  const sendMessage = async (key: SessionKey, command: RpcCommandInput, on = switchesOf(key), goes?: () => void): Promise<RpcResult<unknown>> => {
    if ((goingOn.has(key) || unlevelled.has(key)) && !(await readyFor(key))) return { ok: false, error: 'Not sent.' }
    while (clearing.has(key)) await clearing.get(key)
    if (switchesOf(key) !== on) return { ok: false, error: 'Pi went on in another conversation.' }
    goes?.()
    return send(key, command, get().sessions[key]?.sessionFile) // main knows of a switch first
  }

  /** The same for one that is to wait in Pi's queue; Pi names it in its list before it answers. */
  const enqueue = async (key: SessionKey, w: Waiting, on?: number): Promise<RpcResult<unknown>> => {
    const r = await sendMessage(key, withImages(w.kind === 'steering' ? 'steer' : 'follow_up', w.text, w.images), on, () => lineOf(key).send(w))
    const { disposition } = (r.ok && (r.data as { disposition?: unknown } | undefined)) || {}
    const l = lineOf(key) // another one, if Pi went on elsewhere meanwhile
    const lost = l.sent(w, r.ok && disposition !== 'handled')
    showQueue(key, l)
    const s = get().sessions[key]
    if (s) dropped(s, lost)
    return r
  }

  /** Clears Pi's queue, unless `unless` says not to once the one before is answered. */
  const clear = async (key: SessionKey, unless: () => boolean, gone?: Waiting): Promise<Clear | undefined> => {
    while (clearing.has(key)) await clearing.get(key)
    if (unless()) return undefined
    const c = line(key).clear(gone)
    const sent = send<QueueData>(key, { type: 'clear_queue' }).then((r) => cleared(key, c, r))
    clearing.set(key, sent)
    await sent.finally(() => clearing.delete(key))
    return c
  }
  const cleared = (key: SessionKey, c: Clear, r: RpcResult<QueueData>): void => {
    const l = lineOf(key) // another one, if Pi went on elsewhere meanwhile
    const s = get().sessions[key]
    const lost = l.cleared(c, r.ok ? r.data : undefined)
    showQueue(key, l)
    if (s) dropped(s, lost)
  }

  /** Takes `gone` out of Pi's queue. Resolves to the others that didn't get back in. */
  const remove = async (key: SessionKey, gone: Waiting, on: number, stopsBefore: number): Promise<Draft[]> => {
    const stopped = (): boolean => (stops.get(key)?.count ?? 0) !== stopsBefore
    const c = await clear(key, () => stopped() || !lineOf(key).waiting.includes(gone), gone)
    if (!c) return []
    try {
      const others = (): Waiting[] => lineOf(key).left(c)
      // Pi may have one of the others too. Sent again, it would be in the conversation twice.
      if (others().length) await lineOf(key).quiet(c, stopped)
      for (let w = others()[0]; w; w = others()[0]) {
        if (stopped()) {
          await stops.get(key)?.done // by then Pi has shown what it had in hand
          return drafts(others())
        }
        const { ok } = await enqueue(key, w, on)
        lineOf(key).dealt(c, w)
        if (!ok) return drafts([w, ...others()])
      }
      return []
    } finally {
      lineOf(key).done(c)
    }
  }

  /** Counted while it is under way: Pi may start a run on it before the window hears of one. */
  const counted = async <T>(key: SessionKey, sent: Promise<T>): Promise<T> => {
    underway.set(key, (underway.get(key) ?? 0) + 1)
    const r = await sent
    const left = (underway.get(key) ?? 1) - 1
    if (left) underway.set(key, left)
    else underway.delete(key)
    return r
  }

  /** Fork or clone: Pi goes on in a new file and starts its extensions again, unless an extension cancelled it. */
  const moveOn = <T extends { cancelled: boolean }>(key: SessionKey, command: RpcCommandInput): Promise<RpcResult<T>> => {
    const p = moveOnNow<T>(key, command).finally(() => {
      if (goingOn.get(key) !== p) return
      goingOn.delete(key)
      if (seenElsewhere.delete(key)) void get().refreshState(key)
    })
    goingOn.set(key, p)
    return p
  }
  const moveOnNow = async <T extends { cancelled: boolean }>(key: SessionKey, command: RpcCommandInput): Promise<RpcResult<T>> => {
    const running = send<T>(key, command)
    // A failed one may have got as far as stopping the old extensions.
    const has = relevel(key, running.then((r) => !r.ok || !r.data.cancelled))
    const r = await running
    await has
    if (r.ok && !r.data.cancelled) await get().refreshState(key, true)
    // The first failure is the one to show, whatever the level's own send said after it.
    if (!r.ok) fail(key, r.error)
    return r
  }

  /** The folder of a session that is about to be opened again; throws when even main, asked once more, doesn't know it:
   * Pi would start in some other one. That can take seconds, in which the owner may go on: throws too when `s`, the
   * session as it was, has begun a run or shows another conversation since. */
  const askFolder = async (key: SessionKey, s: SessionState): Promise<string> => {
    await api().getEnvironment(key).catch(() => undefined) // main asks Pi where it is, and tells us (setFolder)
    const now = get().sessions[key]
    const cwd = now?.cwd
    if (now && (now.switches !== s.switches || goingOn.has(key) || (s.sessionFile !== undefined && now.sessionFile !== s.sessionFile)))
      throw new Error('Pi went on in another conversation meanwhile, so nothing was changed.')
    if (now && (underway.has(key) || (now.status !== 'idle' && now.status !== 'exited')))
      throw new Error('You sent a message meanwhile, so nothing was changed. Try again once the run has ended.')
    if (cwd === undefined) throw new Error("The folder this session runs in isn't known right now, so nothing was changed. Try again.")
    if (get().opening) throw new Error('Wait for the other session to open')
    return cwd
  }

  // The open itself; openSession guards it and remembers it for opened().
  const open = async (opts: OpenOptions, onKey?: (key: SessionKey) => void): Promise<SessionKey | undefined> => {
    const st = get()
    const empty = Object.values(st.sessions).find(isEmpty)
    if (empty && empty.status !== 'exited' && !opts.sessionFile && empty.cwd !== undefined && norm(empty.cwd) === norm(opts.cwd)) {
      onKey?.(empty.key)
      set({ activeKey: empty.key, composerFocus: st.composerFocus + 1 })
      return empty.key
    }
    set({ opening: { cwd: opts.cwd } })
    if (empty) await get().closeSession(empty.key)
    try {
      const { key } = await api().open(opts)
      onKey?.(key)
      // The phone opened this file first: the same Pi, which the store may hold already.
      if (get().sessions[key]) {
        set((st) => ({ activeKey: key, error: undefined, opening: undefined, composerFocus: st.composerFocus + 1 }))
        return key
      }
      const early = earlyExits.get(key)
      earlyExits.delete(key)
      if (!opts.sessionFile) fresh.add(key)
      const folder = earlyFolders.get(key)
      earlyFolders.delete(key)
      const s = emptySession(key, folder === null ? undefined : (folder ?? opts.cwd), opts.sessionFile)
      set((st) => ({
        sessions: { ...st.sessions, [key]: early ? reduceExit(s, early, Date.now()) : s },
        activeKey: key,
        error: undefined,
        opening: undefined,
        composerFocus: st.composerFocus + 1
      }))
      if (!early) await get().refreshState(key, opts.sessionFile !== undefined)
      return key
    } catch (e) {
      set({ error: errorMessage(e), opening: undefined })
      return undefined
    }
  }

  const start = (opts: OpenOptions, onKey?: (key: SessionKey) => void): Promise<SessionKey | undefined> => {
    const p = open(opts, onKey)
    pending = p
    return p
  }

  /** The move itself; moveSession holds `pending` for it. */
  const move = async (key: SessionKey, cwd: string): Promise<SessionKey | undefined> => {
    const s = get().sessions[key]
    if (!s) return undefined
    if (get().opening) throw new Error('Wait for the other session to open before moving one')
    if ((s.status !== 'idle' && s.status !== 'exited') || underway.has(key)) throw new Error('Stop the run before moving this session')
    // One that came just after a run ended stays in Pi's queue, and would go with that Pi.
    if (s.status === 'idle' && texts(s.queue).length) throw new Error('A message is still waiting in this session. Stop it, or send another message first.')
    const others = get().activeKey !== key ? get().activeKey : undefined
    const back = (k: SessionKey | undefined): SessionKey | undefined => {
      if (others && get().sessions[others]) set({ activeKey: others }) // a background move keeps the view
      return k
    }
    const unsent = (): ((to: Landed) => void) | undefined => {
      const put = [...moveListeners].flatMap((f) => f(get().sessions[key] ?? s) ?? [])
      get().setDraft(key, false)
      return put.length ? (to) => put.forEach((f) => f(to)) : undefined
    }
    if (!s.sessionFile || (fresh.has(key) && !unread.has(key) && s.messages.length === 0)) {
      const put = unsent()
      await get().closeSession(key)
      const into = (key: SessionKey): void => put?.({ key })
      let next = await start({ cwd }, into)
      if (!next && put) {
        // Back to where it was, with what was typed in it.
        const { error } = get()
        next = s.cwd === undefined ? undefined : await start({ cwd: s.cwd }, into)
        if (next) fail(next, `Couldn't move the session: ${error}`)
        else put(undefined)
      }
      return back(next)
    }
    const from = s.cwd ?? (await askFolder(key, s))
    set({ opening: { cwd } })
    const put = unsent()
    await get().closeSession(key)
    let to = { cwd, sessionFile: s.sessionFile }
    let problem: string | undefined
    try {
      const r = await api().moveSession(s.sessionFile, cwd)
      to.sessionFile = r.file
      if (r.leftover) problem = leftoverNote(r.leftover, TRASH)
    } catch (e) {
      problem = `Couldn't move the session: ${errorMessage(e)}`
      to = { cwd: from, sessionFile: s.sessionFile } // reopen it where it was
    }
    set({ opening: undefined })
    put?.({ file: to.sessionFile })
    const next = await start(to)
    if (problem && next) fail(next, problem) // why it stayed, or the copy left behind
    return back(next)
  }

  return {
    sessions: {},
    diffRequest: 0,
    composerFocus: 0,
    launched: false,

    async startAtLaunch(cwd) {
      const st = get()
      if (st.launched) return undefined
      set({ launched: true })
      // A session the phone opened meanwhile isn't on screen, so it doesn't stand in for the window's own.
      if (st.opening || Object.values(st.sessions).some((s) => !s.fromPhone)) return undefined
      const key = await get().openSession({ cwd })
      return key === undefined ? { error: get().error ?? 'Pi did not start.' } : undefined
    },

    async opened() {
      await pending
    },

    setDraft(key, has) {
      if (has) drafted.add(key)
      else drafted.delete(key)
    },

    openSession(opts) {
      if (get().opening) return Promise.resolve(undefined) // one Pi starting at a time
      return start(opts)
    },
    async closeSession(key) {
      const s = get().sessions[key]
      const leftover = s && isEmpty(s) ? s.sessionFile : undefined
      forget(key)
      try {
        await api().close(key)
        // Pi may have written a header for a session nobody used: it must not stay behind or reach the sidebar. The list
        // is read first, so a file with anything in it is never deleted, whatever the window thinks.
        const list = leftover === undefined ? undefined : await api().listSessions().catch(() => undefined)
        const row = list?.sessions.find((x) => norm(x.file) === norm(leftover!))
        if (row && !row.firstPrompt && !row.name) await api().deleteSession(leftover!)
      } catch (e) {
        const message = errorMessage(e)
        if (message !== 'Session file not found.') set({ error: message }) // nothing was written: nothing to delete
      } finally {
        earlyExits.delete(key) // main sends the exit before close resolves
        earlyFolders.delete(key)
      }
    },

    dropSession: forget,

    setActive(key) {
      const { activeKey, sessions } = get()
      const prev = activeKey ? sessions[activeKey] : undefined
      set({ activeKey: key })
      if (prev && prev.key !== key && isEmpty(prev)) void get().closeSession(prev.key)
    },

    async adoptSession({ key, cwd, sessionFile }) {
      if (get().sessions[key]) return
      const s: SessionState = { ...emptySession(key, cwd, sessionFile), fromPhone: true }
      const early = earlyExits.get(key)
      earlyExits.delete(key)
      set((st) => ({ sessions: { ...st.sessions, [key]: early ? reduceExit(s, early, Date.now()) : s } }))
      if (!early) await get().refreshState(key, true)
    },
    adoptModel(key, model) {
      if (typeof model !== 'object' || model === null || !('provider' in model) || !('id' in model)) return
      const { provider, id } = model
      if (typeof provider !== 'string' || typeof id !== 'string') return
      patch(key, (s) => ({ ...s, model: { provider, id, input: modelInput(model) } }))
      if (get().sessions[key]) void get().refreshState(key) // its context window, and a thinking level Pi clamped
    },
    adoptName(key, name) {
      if (isNewestName(key, ++clock, get().sessions[key]?.sessionFile)) patch(key, (s) => ({ ...s, name: name || undefined }))
    },
    wentOn(key, file) {
      const on = get().sessions[key]?.sessionFile
      // A Fork or Clone of ours is the other reason to be on another file, and shows itself.
      if (on === undefined || norm(on) === norm(file)) return
      if (goingOn.has(key)) return void seenElsewhere.add(key)
      switchTo(key, file)
      stateAt.set(key, ++clock) // a state on its way may still be of the one before
      void get().refreshState(key, true)
    },
    setFolder(key, cwd) {
      if (!get().sessions[key]) return void earlyFolders.set(key, cwd)
      patch(key, (s) => ({ ...s, cwd: cwd ?? undefined }))
    },

    async prompt(key, text, images) {
      patch(key, (s) => (s.status === 'exited' ? s : { ...s, error: undefined })) // the exit reason stays
      const p = { text, images }
      const r = await counted(key, sendMessage(key, withImages('prompt', text, images), undefined, () => lineOf(key).prompt(p)))
      const l = lineOf(key)
      l.prompted(p, r.ok && (r.data as { disposition?: unknown } | undefined)?.disposition !== 'handled')
      showQueue(key, l)
      // An extension's command can fork or reload Pi, and Pi gives no sign of a reload.
      if (ranAsCommand(r)) await relevel(key, Promise.resolve(true))
      return r.ok
    },
    async steer(key, text, images, draft = { text, attachments: [] }) {
      return (await counted(key, enqueue(key, { kind: 'steering', text, images, draft }))).ok
    },
    async followUp(key, text, images, draft = { text, attachments: [] }) {
      return (await counted(key, enqueue(key, { kind: 'followUp', text, images, draft }))).ok
    },
    async abort(key) {
      const held = heldBack.get(key)
      const status = get().sessions[key]?.status
      if (held) for (const letGo of [...held]) letGo()
      if (held && (status === 'idle' || status === 'exited')) return []
      const l = line(key)
      const stopping = clear(key, () => false).then(async (c) => {
        await send(key, { type: 'abort' }) // answered once Pi rests: it has shown by then what it had in hand
        return c!
      })
      stops.set(key, { count: (stops.get(key)?.count ?? 0) + 1, done: stopping })
      l.hurry()
      const c = await stopping
      lineOf(key).done(c)
      return drafts(lineOf(key).left(c))
    },
    removeQueued(key, kind, index, text) {
      const w = line(key).at(kind, index, text)
      if (!w) return Promise.resolve([])
      const on = switchesOf(key)
      const before = stops.get(key)?.count ?? 0
      const run = (): Promise<Draft[]> => remove(key, w, on, before)
      const p = removals.get(key)?.then(run) ?? run()
      const settled = p.catch(() => {})
      removals.set(key, settled)
      void settled.then(() => removals.get(key) === settled && removals.delete(key))
      return p
    },
    openDiff(toolCallId) {
      const key = get().activeKey
      if (!key) return
      patch(key, (s) => ({ ...s, diffTarget: toolCallId }))
      set((st) => ({ diffRequest: st.diffRequest + 1 }))
    },
    closeDiff() {
      const key = get().activeKey
      if (key) patch(key, (s) => (s.diffTarget === undefined ? s : { ...s, diffTarget: undefined }))
    },
    async setModel(key, provider, modelId) {
      const r = await send(key, { type: 'set_model', provider, modelId })
      if (r.ok) patch(key, (s) => ({ ...s, model: { provider, id: modelId, input: modelInput(r.data) } }))
      return r
    },
    async setThinkingLevel(key, level) {
      const r = await send(key, { type: 'set_thinking_level', level })
      if (r.ok) patch(key, (s) => ({ ...s, thinkingLevel: level }))
      return r
    },
    listModels(key) {
      return send(key, { type: 'get_available_models' })
    },
    listThinkingLevels(key) {
      return send(key, { type: 'get_available_thinking_levels' })
    },
    async renameSession(key, name) {
      const under = goingOn.get(key)
      if (under) await under // the new file is the one to rename, not the one before the Fork or Clone
      const sessionFile = get().sessions[key]?.sessionFile
      const shown = (): boolean => norm(get().sessions[key]?.sessionFile ?? '') === norm(sessionFile ?? '')
      // Main knows a session by its file. Pi hasn't named one yet: nothing it could have moved away from either.
      if (sessionFile === undefined) return send(key, { type: 'set_session_name', name })
      const at = ++clock
      try {
        await api().renameSession(sessionFile, name)
      } catch (e) {
        return { ok: false, error: errorMessage(e) }
      }
      // A Pi that took the name has said so in an event, in order with every other one: this answer can come after a
      // newer name's. Without that event main wrote the file.
      if (!shown()) return { ok: true, data: undefined } // the window shows another conversation by now
      if (isNewestName(key, at, sessionFile)) patch(key, (s) => ({ ...s, name }))
      else if (get().sessions[key]?.status === 'exited') {
        // Another name came meanwhile, maybe the phone's. Which one was written last, only the file knows; a name that
        // comes while it is read is newer still, or reads the file itself.
        const before = nameAt.get(key)
        const row = await api().listSessions().then((l) => l.sessions.find((x) => norm(x.file) === norm(sessionFile)), () => undefined)
        if (row && nameAt.get(key) === before && isNewestName(key, ++clock, sessionFile)) patch(key, (s) => ({ ...s, name: row.name }))
      }
      return { ok: true, data: undefined }
    },

    async refreshState(key, withMessages = false) {
      const at = ++clock
      if (withMessages && get().sessions[key]) unread.set(key, at)
      const r = await send<RpcSessionState>(key, { type: 'get_state' })
      const from = get().sessions[key]
      const on = from?.sessionFile
      const elsewhere = r.ok && on !== undefined && r.data.sessionFile !== undefined && norm(on) !== norm(r.data.sessionFile)
      if (!r.ok) settleQueue(key, 0)
      // Only the Fork or Clone itself (it asks for the messages too) can say whether that is its new file.
      else if (elsewhere && goingOn.has(key) && !withMessages) return void seenElsewhere.add(key)
      else if (from && at >= (stateAt.get(key) ?? 0)) {
        stateAt.set(key, at)
        const d = r.data
        if (elsewhere && !goingOn.has(key)) switchTo(key, d.sessionFile!)
        // Messages the window never heard of: this isn't the new session it was opened as.
        else if (d.messageCount > 0 && from.messages.length === 0) fresh.delete(key)
        const named = isNewestName(key, at)
        patch(key, (s) => ({
          ...s,
          // A fork or clone moves Pi to another file: the transcript is reloaded, so per-message extras go.
          ...((withMessages || goingOn.has(key)) && d.sessionFile !== s.sessionFile ? { tools: {}, thinkingTimes: undefined, compaction: undefined } : {}),
          sessionFile: d.sessionFile ?? s.sessionFile,
          name: named ? d.sessionName : s.name,
          thinkingLevel: d.thinkingLevel,
          model: d.model ? { provider: d.model.provider, id: d.model.id, input: modelInput(d.model) } : undefined,
          usage: { input: s.usage?.input ?? 0, output: s.usage?.output ?? 0, contextWindow: d.model?.contextWindow },
          status: s.status === 'exited' ? s.status : d.isCompacting ? 'compacting' : d.isStreaming ? 'running' : 'idle'
        }))
        settleQueue(key, d.pendingMessageCount ?? 0)
        lineOf(key).modes(d.steeringMode, d.followUpMode)
      }
      const wanted = unread.get(key)
      if (wanted === undefined) return
      const m = await send<{ messages: UiMessage[] }>(key, { type: 'get_messages' })
      if (!m.ok || unread.get(key) !== wanted) return // asked for again meanwhile, maybe for another file
      unread.delete(key)
      patch(key, (s) => ({ ...s, messages: m.data.messages }))
    },

    compact(key, instructions) {
      const text = instructions?.trim()
      return send(key, text ? { type: 'compact', customInstructions: text } : { type: 'compact' })
    },
    fork(key, entryId) {
      return moveOn<{ text?: string; cancelled: boolean }>(key, { type: 'fork', entryId })
    },
    clone(key) {
      return moveOn(key, { type: 'clone' })
    },
    async reload(key, onKey) {
      const s = get().sessions[key]
      if (!s) return undefined
      if (get().opening) throw new Error('Wait for the other session to open to run /reload')
      const cwd = s.cwd ?? (await askFolder(key, s))
      const file = (get().sessions[key] ?? s).messages.length > 0 || unread.has(key) ? s.sessionFile : undefined
      ended(key)
      // Hold the one-open slot while the old Pi closes, so nothing else can start and leave this one unopened.
      set({ opening: { cwd } })
      await get().closeSession(key)
      set({ opening: undefined })
      return start({ cwd, sessionFile: file }, onKey)
    },

    moveSession(key, cwd) {
      const p = move(key, cwd)
      pending = p.catch(() => undefined) // opened() waits for the whole move, close included
      return p
    },

    applyEvent(key, event) {
      get().applyEvents([{ key, event, at: Date.now() }])
    },

    applyEvents(batch) {
      set((st) => {
        let sessions = st.sessions
        for (const { key, event, at } of batch) {
          const s = sessions[key]
          if (!s) continue
          // One malformed event must not lose the rest of the batch (or the exit that flushed it): it shows in the
          // session's error and the others still apply.
          let next: SessionState
          try {
            next = reduce(s, event, at)
          } catch (e) {
            next = { ...s, error: `Couldn't apply Pi's ${event.type} event: ${errorMessage(e)}` }
          }
          if (next === s) continue
          if (sessions === st.sessions) sessions = { ...sessions } // one copy per batch
          sessions[key] = next
        }
        return sessions === st.sessions ? st : { sessions }
      })
      for (const { key, event } of batch) {
        if (event.type === 'session_info_changed') isNewestName(key, ++clock) // the reducer has shown it
        const left = event.type === 'queue_update' ? queued.get(key) : undefined
        if (left && !left.other) {
          // It goes on from what the window had last: that was the new conversation's queue.
          const now = get().sessions[key]?.queue ?? left.was.queue
          if (left.line.goesOnAs(now, lineOf(key))) {
            queued.delete(key)
            lineOf(key).goOnIn(left.line)
            lines.set(key, left.line)
          } else left.other = true
        }
        const s = get().sessions[key]
        if (s) {
          const l = lineOf(key)
          const before = l.texts
          const lost = l.event(event)
          if (event.type === 'queue_update' || !sameTexts(before, l.texts)) showQueue(key, l)
          dropped(s, lost)
        }
        // A run that begins delivers what waits, so this one is most likely in another conversation.
        if (event.type === 'agent_start' && texts(get().sessions[key]?.queue ?? { steering: [], followUp: [] }).length) void get().refreshState(key)
        const to = moveTarget(event)
        if (to) moves.set(key, to)
        // agent_settled: the run and anything queued after it are done.
        if (event.type === 'agent_settled' && moves.has(key)) {
          const dest = moves.get(key)!
          moves.delete(key)
          moving = moving
            .then(() => get().opened())
            .then(() => get().moveSession(key, dest))
            .catch((e: unknown) => fail(key, `Couldn't move the session: ${errorMessage(e)}`))
        }
      }
    },

    applyExit(key, info) {
      ended(key)
      const s = get().sessions[key]
      if (!s) earlyExits.set(key, info)
      // A session the phone was opening closes again when the phone goes away; nobody saw it here. It ended cleanly, so
      // there is no reason to show, and its row in the sidebar opens it afresh.
      else if (s.fromPhone && get().activeKey !== key && !drafted.has(key) && info.code === 0 && !info.stderrTail.trim())
        set((st) => {
          const sessions = { ...st.sessions }
          delete sessions[key]
          return { sessions }
        })
      else patch(key, (s) => reduceExit(s, info, Date.now()))
    }
  }
})

/** How long a streaming delta may wait to share a store update with the ones after it (ms). */
export const BATCH_MS = 33

/** Events that may wait for the batch; every other event flushes the queue and is applied at once. */
const deltas = new Set(['message_update', 'tool_execution_update'])

/**
 * Route main-process events into the store. Call once; returns an unsubscribe, which applies what is queued.
 * Deltas are queued in arrival order and applied together at most BATCH_MS later (setTimeout, which keeps running
 * while the window is hidden); any other event and every exit applies the queue first, so order never changes.
 */
export function connectPi(pi: PiApi = window.pi): () => void {
  const { applyEvents, applyExit } = usePiStore.getState()
  let queue: QueuedEvent[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    if (!queue.length) return
    const batch = queue
    queue = []
    applyEvents(batch)
  }
  const offEvent = pi.onEvent((key, event) => {
    queue.push({ key, event, at: Date.now() })
    if (!deltas.has(event.type)) flush()
    else timer ??= setTimeout(flush, BATCH_MS)
  })
  const offExit = pi.onExit((key, info) => {
    flush()
    applyExit(key, info)
  })
  // What a phone does (remote control). Main tells of a session before its first event.
  const offOpened = pi.onRemoteOpened?.((s) => void usePiStore.getState().adoptSession(s))
  const offModel = pi.onRemoteModel?.((key, model) => usePiStore.getState().adoptModel(key, model))
  return () => {
    flush()
    offEvent()
    offExit()
    offOpened?.()
    offModel?.()
  }
}
