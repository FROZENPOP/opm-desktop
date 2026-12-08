// When each run and each running tool started, as first seen in the store (which keeps durations, not start times).
// Subscribed at import, so times are known even while the Activity tab is hidden.
// ponytail: first-seen time, not Pi's; a startedAt in the store's ToolRun would be exact if it ever matters.
import type { SessionKey } from '../../../../shared/ipc'
import { usePiStore, type PiStore } from '../../store'

export const isBusy = (status: string): boolean =>
  status === 'running' || status === 'compacting' || status === 'retrying'

const runs = new Map<SessionKey, number>()
const tools = new Map<string, number>()
const seenTools = new Map<SessionKey, object>()
let seenSessions: PiStore['sessions'] | undefined

function track(st: PiStore): void {
  if (st.sessions === seenSessions) return
  seenSessions = st.sessions
  const now = Date.now()
  for (const key of runs.keys()) if (!st.sessions[key]) runs.delete(key)
  for (const s of Object.values(st.sessions)) {
    if (!isBusy(s.status)) runs.delete(s.key)
    else if (!runs.has(s.key)) runs.set(s.key, now)
    if (seenTools.get(s.key) === s.tools) continue
    seenTools.set(s.key, s.tools)
    for (const t of Object.values(s.tools)) {
      const id = `${s.key}:${t.toolCallId}`
      if (t.state !== 'running') tools.delete(id)
      else if (!tools.has(id)) tools.set(id, now)
    }
  }
}
track(usePiStore.getState())
usePiStore.subscribe(track)

export const runStart = (key: SessionKey): number | undefined => runs.get(key)
export const toolStart = (key: SessionKey, toolCallId: string): number | undefined => tools.get(`${key}:${toolCallId}`)

/** 12s, 3m 05s, 1h 02m. */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}
