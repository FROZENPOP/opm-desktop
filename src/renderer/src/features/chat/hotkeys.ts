// Every keyboard shortcut the app binds, in one list: /help shows it, and the shell's handler (app/shortcuts.ts)
// takes its keys from it, so the two can't drift. Spelled the Windows way; keyLabel (platform.ts) turns `keys` into what
// the user reads on macOS.

export interface Shortcut {
  keys: string
  does: string
  /** Set for the shell's Ctrl+<key> (Cmd on macOS) shortcuts: the lowercase KeyboardEvent.key. */
  mod?: string
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: 'Enter', does: 'Send; while Pi works, steer' },
  { keys: 'Shift+Enter', does: 'New line' },
  { keys: 'Alt+Enter', does: 'While Pi works, queue a follow-up' },
  { keys: 'Esc', does: 'Stop the run' },
  { keys: '/', does: 'Commands (at the start of the message)' },
  { keys: 'Ctrl+N', does: 'New session', mod: 'n' },
  { keys: 'Ctrl+F', does: 'Find in the conversation', mod: 'f' },
  { keys: 'Ctrl+K', does: 'Search sessions', mod: 'k' },
  { keys: 'Ctrl+B', does: 'Show or hide the sidebar', mod: 'b' },
  { keys: 'Ctrl+J', does: 'Show or hide the right pane', mod: 'j' },
  { keys: 'Ctrl+,', does: 'Settings', mod: ',' },
  // Handled by the main process (src/main/window/zoom.ts); listed here only.
  { keys: 'Ctrl+= / Ctrl+-', does: 'Zoom in or out' },
  { keys: 'Ctrl+0', does: 'Reset zoom' }
]
