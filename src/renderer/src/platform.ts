// The one place in the renderer that looks at the platform. The code spells shortcuts the Windows way (`Ctrl+N`);
// keyLabel turns that into what the user reads. The `mac` arguments exist so tests can check both on either machine.

export const isMac = navigator.userAgent.includes('Macintosh')

/** Where a deleted file goes, as the system calls it. */
export const TRASH = isMac ? 'Trash' : 'Recycle Bin'

/** The app's shortcut key is held: Cmd without Ctrl on macOS, Ctrl without Cmd (the Windows key) elsewhere. */
export const hasMod = (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>, mac = isMac): boolean =>
  mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey

/** `Ctrl+N` → `⌘N` and `Alt+Enter` → `Option+Enter` on macOS; unchanged elsewhere. */
export const keyLabel = (keys: string, mac = isMac): string =>
  mac ? keys.replaceAll('Ctrl+', '⌘').replaceAll('Alt+', 'Option+') : keys
