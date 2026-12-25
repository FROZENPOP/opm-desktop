// Extension UI requests waiting in the renderer: dialogs per session (oldest first) and notify toasts.
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { SessionKey } from '../../../../shared/ipc'
import type { ExtensionUiRequest } from './api'

export type DialogRequest = Extract<ExtensionUiRequest, { method: 'select' | 'confirm' | 'input' | 'editor' }> & {
  /** The folder the session was in when Pi asked; absent when that wasn't known. */
  from?: string
}
export type NotifyRequest = Extract<ExtensionUiRequest, { method: 'notify' }>
export interface Toast {
  key: SessionKey
  id: string
  message: string
  kind: 'info' | 'warning' | 'error'
}

interface Pending {
  dialogs: Record<SessionKey, DialogRequest[]>
  toasts: Toast[]
  /** `from`: the folder the session is in. */
  add(key: SessionKey, request: ExtensionUiRequest, from?: string): void
  remove(key: SessionKey, id: string): void
  dismissToast(id: string): void
  /** Its Pi runs in `cwd` now. What it asked in the folder it left is withdrawn by main, a moment later: until then it must
   * neither stand under the new folder's name nor be answered. */
  movedTo(key: SessionKey, cwd: string): void
  /** The session settled or exited (its dialogs are moot), or closed (its toasts go too). */
  dropSession(key: SessionKey, closed: boolean): void
}

const DIALOGS = new Set(['select', 'confirm', 'input', 'editor'])

export const usePending = create<Pending>()((set, get) => ({
  dialogs: {},
  toasts: [],
  add(key, r, from) {
    if (typeof r.id !== 'string') return
    if (r.method === 'notify') {
      const kind = r.notifyType === 'warning' || r.notifyType === 'error' ? r.notifyType : 'info'
      set((s) => ({ toasts: [...s.toasts, { key, id: `${key}:${r.id}`, message: String(r.message), kind }] }))
      return
    }
    // setStatus, setWidget, setTitle, set_editor_text: ignored for now.
    if (!DIALOGS.has(r.method) || (r.method === 'select' && !Array.isArray(r.options))) return
    const dialog = { ...r, from } as DialogRequest
    set((s) => ({ dialogs: { ...s.dialogs, [key]: [...(s.dialogs[key] ?? []), dialog] } }))
    // Pi resolves a timed-out dialog itself; the card just goes away.
    if ('timeout' in dialog && typeof dialog.timeout === 'number' && dialog.timeout > 0) {
      setTimeout(() => get().remove(key, dialog.id), dialog.timeout)
    }
  },
  remove(key, id) {
    set((s) => {
      const list = s.dialogs[key]
      if (!list?.some((d) => d.id === id)) return s
      const rest = list.filter((d) => d.id !== id)
      const dialogs = { ...s.dialogs }
      if (rest.length) dialogs[key] = rest
      else delete dialogs[key]
      return { dialogs }
    })
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },
  movedTo(key, cwd) {
    for (const d of get().dialogs[key] ?? []) if (d.from !== undefined && bare(d.from) !== bare(cwd)) get().remove(key, d.id)
  },
  dropSession(key, closed) {
    set((s) => {
      const dialogs = { ...s.dialogs }
      delete dialogs[key]
      return { dialogs, toasts: closed ? s.toasts.filter((t) => t.key !== key) : s.toasts }
    })
  }
}))

const bare = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '')
const counts = (dialogs: Record<SessionKey, DialogRequest[]>): Record<SessionKey, number> =>
  Object.fromEntries(Object.entries(dialogs).map(([k, list]) => [k, list.length]))

/** Approvals waiting per session, for the Activity tab: the number of open dialogs per session key. */
export function usePendingApprovals(): Record<SessionKey, number> {
  return usePending(useShallow((s) => counts(s.dialogs)))
}
