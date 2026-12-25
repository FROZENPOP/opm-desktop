import { basename } from 'node:path'
import type { PiEvent, SessionKey } from '../../shared/ipc'

export interface ShownNotification {
  close(): void
}

/** Shows one notification; tests pass a fake to see what would be shown. */
export type ShowNotification = (n: { title: string; body: string; onClick: () => void }) => ShownNotification

export interface NotifierHost {
  show: ShowNotification
  /** True while the app window has focus: then nothing is shown. */
  isFocused(): boolean
  /** OPM_HEADLESS=1: nothing is ever shown. */
  isHeadless(): boolean
  /** The notification for this session was clicked. */
  activate(key: SessionKey): void
}

interface Session {
  /** Undefined when it isn't known. */
  cwd?: string
  name?: string
  lastError: boolean
  shown?: ShownNotification
}

export interface Notifier {
  add(key: SessionKey, cwd: string): void
  setName(key: SessionKey, name: string | undefined): void
  /** Pi went on in another folder. */
  setFolder(key: SessionKey, cwd: string | undefined): void
  event(key: SessionKey, e: PiEvent): void
  exited(key: SessionKey): void
  remove(key: SessionKey): void
  /** Every session closed at once (quit, renderer reset): close every notification and forget them. */
  clear(): void
}

const DIALOGS = new Set(['select', 'confirm', 'input', 'editor'])

/**
 * Done notifications: a run settled, Pi exited, or a dialog waits, while the window isn't focused. One per session (a
 * newer one closes the previous). The body is "<session name or folder name>: <what happened>" and never carries prompt,
 * output or command text.
 */
export function createNotifier(host: NotifierHost): Notifier {
  const sessions = new Map<SessionKey, Session>()

  const notify = (key: SessionKey, what: string): void => {
    const s = sessions.get(key)
    if (!s || host.isHeadless() || host.isFocused()) return
    s.shown?.close()
    s.shown = host.show({
      title: 'OPM Desktop',
      body: `${s.name || (s.cwd === undefined ? 'A session' : basename(s.cwd) || s.cwd)}: ${what}`,
      onClick: () => host.activate(key)
    })
  }

  return {
    add(key: SessionKey, cwd: string): void {
      sessions.set(key, { cwd, lastError: false })
    },
    setName(key: SessionKey, name: string | undefined): void {
      const s = sessions.get(key)
      if (s) s.name = name
    },
    setFolder(key: SessionKey, cwd: string | undefined): void {
      const s = sessions.get(key)
      if (s) s.cwd = cwd
    },
    event(key: SessionKey, e: PiEvent): void {
      const s = sessions.get(key)
      if (!s) return
      const r = e as Record<string, unknown>
      if (e.type === 'session_info_changed') s.name = typeof r.name === 'string' ? r.name : undefined
      else if (e.type === 'agent_start') s.lastError = false
      else if (e.type === 'message_end') {
        const m = r.message as { role?: unknown; stopReason?: unknown } | undefined
        if (m?.role === 'assistant') s.lastError = m.stopReason === 'error'
      } else if (e.type === 'agent_settled') {
        notify(key, s.lastError ? 'stopped with an error' : 'finished')
        s.lastError = false
      } else if (e.type === 'extension_ui_request' && typeof r.method === 'string' && DIALOGS.has(r.method)) {
        const gate = r.method === 'select' && Array.isArray(r.options) && r.options.includes('Allow once')
        notify(key, gate ? 'needs your approval' : 'needs an answer')
      }
    },
    /** Pi exited on its own (not closed by the app). The entry stays until close, so its notification stays clickable. */
    exited(key: SessionKey): void {
      notify(key, 'stopped with an error')
    },
    /** The session was closed: its notification goes too. */
    remove(key: SessionKey): void {
      sessions.get(key)?.shown?.close()
      sessions.delete(key)
    },
    clear(): void {
      for (const s of sessions.values()) s.shown?.close()
      sessions.clear()
    }
  }
}
