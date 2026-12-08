import { create } from 'zustand'
import type { RpcSessionState } from '@earendil-works/pi-coding-agent'
import type {
  ExitInfo,
  OpenOptions,
  PiApi,
  PiEvent,
  RpcCommandInput,
  RpcResult,
  SessionKey
} from '../../../shared/ipc'
import { reduce, reduceExit } from './reduce'
import { emptySession, type ImageContent, type ModelInput, type SessionState, type UiMessage } from './types'

export * from './types'
export { reduce } from './reduce'

/** A model as Pi reports it (get_state, get_available_models). */
export type PiModel = NonNullable<RpcSessionState['model']>

type QueueData = { steering: string[]; followUp: string[] }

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

  openSession(opts: OpenOptions): Promise<SessionKey | undefined>
  closeSession(key: SessionKey): Promise<void>
  setActive(key: SessionKey | undefined): void
  /** Resolves false when Pi rejected the prompt (the error is in the session). */
  prompt(key: SessionKey, text: string, images?: ImageContent[]): Promise<boolean>
  /** Resolves false when Pi rejected it (the error is in the session). */
  steer(key: SessionKey, text: string, images?: ImageContent[]): Promise<boolean>
  followUp(key: SessionKey, text: string, images?: ImageContent[]): Promise<boolean>
  /** Stop: clear_queue, then abort (Pi keeps the queue on abort). Resolves to the cleared texts, steering first. */
  abort(key: SessionKey): Promise<string[]>
  /**
   * Remove one queued message, matched by text. Pi can only clear the whole queue, so this clears it and re-queues
   * the rest. Resolves to texts it could not re-queue.
   */
  removeQueued(key: SessionKey, kind: 'steering' | 'followUp', text: string): Promise<string[]>
  /** Show an edit/write tool call (by toolCallId) in the right pane of the active session. */
  openDiff(toolCallId: string): void
  closeDiff(): void
  setModel(key: SessionKey, provider: string, modelId: string): Promise<RpcResult<unknown>>
  setThinkingLevel(key: SessionKey, level: string): Promise<RpcResult<unknown>>
  listModels(key: SessionKey): Promise<RpcResult<{ models: PiModel[] }>>
  listThinkingLevels(key: SessionKey): Promise<RpcResult<{ levels: string[] }>>
  /** Through Pi (set_session_name) while it runs; once it has exited, straight to the session file. */
  renameSession(key: SessionKey, name: string): Promise<RpcResult<unknown>>
  refreshState(key: SessionKey, withMessages?: boolean): Promise<void>

  applyEvent(key: SessionKey, event: PiEvent): void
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

  /** Send a command; a failure lands in the session (see fail) instead of being thrown. */
  const send = async <T>(key: SessionKey, command: RpcCommandInput): Promise<RpcResult<T>> => {
    let r: RpcResult<T>
    try {
      r = await api().send<T>(key, command)
    } catch (e) {
      r = { ok: false, error: errorMessage(e) }
    }
    if (!r.ok) fail(key, r.error)
    return r
  }

  return {
    sessions: {},
    diffRequest: 0,

    async openSession(opts) {
      if (get().opening) return undefined // one Pi starting at a time
      set({ opening: { cwd: opts.cwd } })
      try {
        const { key } = await api().open(opts)
        const early = earlyExits.get(key)
        earlyExits.delete(key)
        const fresh = emptySession(key, opts.cwd, opts.sessionFile)
        set((st) => ({
          sessions: { ...st.sessions, [key]: early ? reduceExit(fresh, early, Date.now()) : fresh },
          activeKey: key,
          error: undefined,
          opening: undefined
        }))
        if (!early) await get().refreshState(key, opts.sessionFile !== undefined)
        return key
      } catch (e) {
        set({ error: errorMessage(e), opening: undefined })
        return undefined
      }
    },

    async closeSession(key) {
      set((st) => {
        const sessions = { ...st.sessions }
        delete sessions[key]
        return { sessions, activeKey: st.activeKey === key ? undefined : st.activeKey }
      })
      try {
        await api().close(key)
      } catch (e) {
        set({ error: errorMessage(e) })
      } finally {
        earlyExits.delete(key) // main sends the exit before close resolves
      }
    },

    setActive(key) {
      set({ activeKey: key })
    },

    async prompt(key, text, images) {
      patch(key, (s) => (s.status === 'exited' ? s : { ...s, error: undefined })) // the exit reason stays
      return (await send(key, withImages('prompt', text, images))).ok
    },
    async steer(key, text, images) {
      return (await send(key, withImages('steer', text, images))).ok
    },
    async followUp(key, text, images) {
      return (await send(key, withImages('follow_up', text, images))).ok
    },
    async abort(key) {
      const r = await send<QueueData>(key, { type: 'clear_queue' })
      await send(key, { type: 'abort' })
      return r.ok ? [...r.data.steering, ...r.data.followUp] : []
    },
    async removeQueued(key, kind, text) {
      const r = await send<QueueData>(key, { type: 'clear_queue' })
      if (!r.ok) return []
      const { steering, followUp } = r.data
      const list = kind === 'steering' ? steering : followUp
      const i = list.indexOf(text)
      if (i !== -1) list.splice(i, 1)
      const rest = [
        ...steering.map((message) => ({ type: 'steer', message })),
        ...followUp.map((message) => ({ type: 'follow_up', message }))
      ]
      for (const [n, command] of rest.entries()) {
        if (!(await send(key, command)).ok) return rest.slice(n).map((c) => c.message)
      }
      return []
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
      const s = get().sessions[key]
      // A dead Pi can't rename; with nothing running on the file, write the name to it directly.
      if (s?.status === 'exited' && s.sessionFile) {
        try {
          await api().renameSession(s.sessionFile, name)
        } catch (e) {
          return { ok: false, error: errorMessage(e) }
        }
        patch(key, (s) => ({ ...s, name }))
        return { ok: true, data: undefined }
      }
      const r = await send(key, { type: 'set_session_name', name })
      if (r.ok) patch(key, (s) => ({ ...s, name }))
      return r
    },

    async refreshState(key, withMessages = false) {
      const r = await send<RpcSessionState>(key, { type: 'get_state' })
      if (r.ok) {
        const d = r.data
        patch(key, (s) => ({
          ...s,
          sessionFile: d.sessionFile ?? s.sessionFile,
          name: d.sessionName,
          thinkingLevel: d.thinkingLevel,
          model: d.model ? { provider: d.model.provider, id: d.model.id, input: modelInput(d.model) } : undefined,
          usage: { input: s.usage?.input ?? 0, output: s.usage?.output ?? 0, contextWindow: d.model?.contextWindow },
          status: s.status === 'exited' ? s.status : d.isCompacting ? 'compacting' : d.isStreaming ? 'running' : 'idle'
        }))
      }
      if (!withMessages) return
      const m = await send<{ messages: UiMessage[] }>(key, { type: 'get_messages' })
      if (m.ok) patch(key, (s) => ({ ...s, messages: m.data.messages }))
    },

    applyEvent(key, event) {
      patch(key, (s) => reduce(s, event, Date.now()))
    },

    applyExit(key, info) {
      if (!get().sessions[key]) earlyExits.set(key, info)
      else patch(key, (s) => reduceExit(s, info, Date.now()))
    }
  }
})

/** Route main-process events into the store. Call once; returns an unsubscribe. */
export function connectPi(pi: PiApi = window.pi): () => void {
  const { applyEvent, applyExit } = usePiStore.getState()
  const offEvent = pi.onEvent((key, event) => applyEvent(key, event))
  const offExit = pi.onExit((key, info) => applyExit(key, info))
  return () => {
    offEvent()
    offExit()
  }
}
