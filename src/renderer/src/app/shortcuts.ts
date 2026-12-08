import { usePiStore } from '../store'

/** Same as the sidebar's "New session": a new session in the active folder, or the empty state. */
export function newSession(): void {
  const { sessions, activeKey, opening, openSession, setActive } = usePiStore.getState()
  if (opening) return // one Pi at a time: a held or repeated Ctrl+N must not spawn several
  const cwd = activeKey ? sessions[activeKey]?.cwd : undefined
  if (cwd) void openSession({ cwd })
  else setActive(undefined)
}

/** App-wide shortcuts: Ctrl+B toggles the sidebar, Ctrl+N starts a new session. */
export function handleShellKey(e: KeyboardEvent, toggleSidebar: () => void): void {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return
  if (e.isComposing || e.keyCode === 229) return // the IME owns the key mid-composition
  const key = e.key.toLowerCase()
  if (key !== 'b' && key !== 'n') return
  e.preventDefault()
  if (e.repeat) return
  if (key === 'b') toggleSidebar()
  else newSession()
}
