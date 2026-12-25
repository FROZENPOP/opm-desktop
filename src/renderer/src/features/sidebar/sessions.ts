import { visibleText } from '../../visible-text'
import type { SessionSummary } from '../../../../shared/ipc'

export interface Group {
  cwd: string
  label: string
  sessions: SessionSummary[]
}

export const rowTitle = (s: Pick<SessionSummary, 'name' | 'firstPrompt'>): string => s.name ?? s.firstPrompt ?? 'Untitled session'

/** Group by folder; the list is newest first, so groups come out ordered by their newest session. */
export function groupByFolder(list: SessionSummary[]): Group[] {
  const groups = new Map<string, Group>()
  for (const s of list) {
    const k = folderKey(s.cwd)
    const g = groups.get(k) ?? { cwd: s.cwd, label: visibleText(s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd), sessions: [] }
    g.sessions.push(s)
    groups.set(k, g)
  }
  return [...groups.values()]
}

/** Sessions where every word of the query appears, case-insensitively, in the name, the first prompt or the folder. */
export function matchSessions(list: SessionSummary[], query: string): SessionSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  return list.filter((s) => {
    const text = [s.name, s.firstPrompt, s.cwd].join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Windows paths compare case-insensitively and with either slash. */
export const samePath = (p: string): string => p.replace(/\//g, '\\').toLowerCase()

/** One key per folder: samePath without trailing slashes. */
export const folderKey = (p: string): string => samePath(p).replace(/\\+$/, '')

export function relativeTime(ms: number, now = Date.now()): string {
  const s = Math.max(0, (now - ms) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// Collapsed folders, remembered between runs by samePath key. Anything unreadable means every folder starts open.
const COLLAPSED_KEY = 'opm.sidebar.collapsed'

export function rememberedCollapsed(): Set<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]')
    return new Set(Array.isArray(saved) ? saved.filter((p): p is string => typeof p === 'string').map(folderKey) : [])
  } catch {
    return new Set()
  }
}

export function rememberCollapsed(collapsed: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]))
  } catch {
    // storage unavailable: folders just start open next time
  }
}
