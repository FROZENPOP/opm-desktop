import { usePiStore } from '../store'

/** Same as the sidebar's "New session": a new session in the active folder, or the empty state. */
export function newSession(): void {
  const { sessions, activeKey, opening, openSession, setActive } = usePiStore.getState()
  if (opening) return // one Pi at a time: a held or repeated Ctrl+N must not spawn several
  const cwd = activeKey ? sessions[activeKey]?.cwd : undefined
  if (cwd) void openSession({ cwd })
  else setActive(undefined)
}

/** App-wide shortcuts: Ctrl+B toggles the sidebar, Ctrl+J the right pane, Ctrl+N starts a new session, Ctrl+, opens
 * Settings, Ctrl+K focuses the session search. */
export function handleShellKey(
  e: KeyboardEvent,
  toggleSidebar: () => void,
  togglePane: () => void,
  openSettings: () => void = () => {},
  focusSearch: () => void = () => {}
): void {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return
  if (e.isComposing || e.keyCode === 229) return // the IME owns the key mid-composition
  const key = e.key.toLowerCase()
  if (key !== 'b' && key !== 'j' && key !== 'n' && key !== ',' && key !== 'k') return
  e.preventDefault()
  if (e.repeat) return
  if (key === 'b') toggleSidebar()
  else if (key === 'j') togglePane()
  else if (key === ',') openSettings()
  else if (key === 'k') focusSearch()
  else newSession()
}
