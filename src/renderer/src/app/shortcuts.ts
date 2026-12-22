import { usePiStore } from '../store'
import { SHORTCUTS } from '../features/chat/hotkeys'
import { requestFind } from '../features/find/find-request'
import { hasMod } from '../platform'

/** The Ctrl (Cmd on macOS) keys this handler answers: exactly the ones /help lists (features/chat/hotkeys.ts). */
const MOD_KEYS = new Set(SHORTCUTS.flatMap((s) => (s.mod ? [s.mod] : [])))

/** Same as the sidebar's "New session": a new session in the active folder, or the empty state. */
export function newSession(): void {
  const { sessions, activeKey, opening, openSession, setActive } = usePiStore.getState()
  if (opening) return // one Pi at a time: a held or repeated Ctrl+N must not spawn several
  const cwd = activeKey ? sessions[activeKey]?.cwd : undefined
  if (cwd) void openSession({ cwd })
  else setActive(undefined)
}

/** App-wide shortcuts: Ctrl+B toggles the sidebar, Ctrl+J the right pane, Ctrl+N starts a new session, Ctrl+, opens
 * Settings, Ctrl+K focuses the session search, Ctrl+F finds in the conversation on screen. On macOS they take Cmd, and
 * Ctrl is left to the text fields (Ctrl+F, B, N and K move the caret there). */
export function handleShellKey(
  e: KeyboardEvent,
  toggleSidebar: () => void,
  togglePane: () => void,
  openSettings: () => void = () => {},
  focusSearch: () => void = () => {}
): void {
  if (!hasMod(e) || e.shiftKey || e.altKey) return
  if (e.isComposing || e.keyCode === 229) return // the IME owns the key mid-composition
  const key = e.key.toLowerCase()
  if (!MOD_KEYS.has(key)) return
  e.preventDefault()
  if (e.repeat) return
  if (key === 'b') toggleSidebar()
  else if (key === 'j') togglePane()
  else if (key === ',') openSettings()
  else if (key === 'k') focusSearch()
  else if (key === 'f') requestFind()
  else newSession()
}
