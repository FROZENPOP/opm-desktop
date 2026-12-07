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
import { reduce } from './reduce'
import { emptySession, type SessionState, type UiMessage } from './types'

export * from './types'
export { reduce } from './reduce'

export interface PiStore {
  sessions: Record<SessionKey, SessionState>
  activeKey?: SessionKey
  /** Errors that belong to no session (e.g. a folder that failed to open). */
  error?: string
  /** Set while an `open` is pending (Pi is starting), cleared when it resolves or fails. */
  opening?: { cwd: string }

  openSession(opts: OpenOptions): Promise<SessionKey | undefined>
  closeSession(key: SessionKey): Promise<void>
  setActive(key: SessionKey | undefined): void
  prompt(key: SessionKey, text: string): Promise<void>
  steer(key: SessionKey, text: string): Promise<void>
  followUp(key: SessionKey, text: string): Promise<void>
  abort(key: SessionKey): Promise<void>
  setModel(key: SessionKey, provider: string, modelId: string): Promise<void>
  setThinkingLevel(key: SessionKey, level: string): Promise<void>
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

function exitedState(s: SessionState, info: ExitInfo): SessionState {
  const tail = info.stderrTail.trim()
  const error = `Pi exited (code ${info.code ?? 'none'}).` + (tail ? `\n${tail}` : '')
  return { ...s, status: 'exited', error }
}

export const usePiStore = create<PiStore>()((set, get) => {
  const patch = (key: SessionKey, fn: (s: SessionState) => SessionState): void =>
    set((st) => {
      const s = st.sessions[key]
      if (!s) return st
      const next = fn(s)
      return next === s ? st : { sessions: { ...st.sessions, [key]: next } }
    })

  /** Send a command; a failure lands in the session's error instead of being thrown. */
  const send = async <T>(key: SessionKey, command: RpcCommandInput): Promise<RpcResult<T>> => {
    let r: RpcResult<T>
    try {
      r = await api().send<T>(key, command)
    } catch (e) {
      r = { ok: false, error: errorMessage(e) }
    }
    if (!r.ok) patch(key, (s) => ({ ...s, error: r.error }))
    return r
  }

  return {
    sessions: {},

    async openSession(opts) {
      set({ opening: { cwd: opts.cwd } })
      try {
        const { key } = await api().open(opts)
        const early = earlyExits.get(key)
        earlyExits.delete(key)
        const fresh = emptySession(key, opts.cwd, opts.sessionFile)
        set((st) => ({
          sessions: { ...st.sessions, [key]: early ? exitedState(fresh, early) : fresh },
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

    async prompt(key, text) {
      patch(key, (s) => ({ ...s, error: undefined }))
      await send(key, { type: 'prompt', message: text })
    },
    async steer(key, text) {
      await send(key, { type: 'steer', message: text })
    },
    async followUp(key, text) {
      await send(key, { type: 'follow_up', message: text })
    },
    async abort(key) {
      await send(key, { type: 'abort' })
    },
    async setModel(key, provider, modelId) {
      const r = await send(key, { type: 'set_model', provider, modelId })
      if (r.ok) patch(key, (s) => ({ ...s, model: { provider, id: modelId } }))
    },
    async setThinkingLevel(key, level) {
      const r = await send(key, { type: 'set_thinking_level', level })
      if (r.ok) patch(key, (s) => ({ ...s, thinkingLevel: level }))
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
          model: d.model ? { provider: d.model.provider, id: d.model.id } : undefined,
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
      else patch(key, (s) => exitedState(s, info))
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
