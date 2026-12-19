// Every keyboard shortcut the app binds, in one list: /help shows it, and the shell's handler (app/shortcuts.ts)
// takes its Ctrl keys from it, so the two can't drift.

export interface Shortcut {
  keys: string
  does: string
  /** Set for the shell's Ctrl+<key> shortcuts: the lowercase KeyboardEvent.key. */
  ctrl?: string
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: 'Enter', does: 'Send; while Pi works, steer' },
  { keys: 'Shift+Enter', does: 'New line' },
  { keys: 'Alt+Enter', does: 'While Pi works, queue a follow-up' },
  { keys: 'Esc', does: 'Stop the run' },
  { keys: '/', does: 'Commands (at the start of the message)' },
  { keys: 'Ctrl+N', does: 'New session', ctrl: 'n' },
  { keys: 'Ctrl+F', does: 'Find in the conversation', ctrl: 'f' },
  { keys: 'Ctrl+K', does: 'Search sessions', ctrl: 'k' },
  { keys: 'Ctrl+B', does: 'Show or hide the sidebar', ctrl: 'b' },
  { keys: 'Ctrl+J', does: 'Show or hide the right pane', ctrl: 'j' },
  { keys: 'Ctrl+,', does: 'Settings', ctrl: ',' },
  // Handled by the main process (src/main/window/zoom.ts); listed here only.
  { keys: 'Ctrl+= / Ctrl+-', does: 'Zoom in or out' },
  { keys: 'Ctrl+0', does: 'Reset zoom' }
]
