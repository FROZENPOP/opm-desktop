// The permission level the app remembers (localStorage) and sends to every session as `/opm-permissions <level>`.

export const LEVELS = [
  { id: 'read-only', label: 'Read only', detail: 'Reads and searches; asks before web access; never edits or runs commands' },
  { id: 'ask', label: 'Ask', detail: 'Asks before every edit, command or other tool' },
  { id: 'auto-edit', label: 'Auto-accept edits', detail: 'Edits inside the folder freely; asks for the rest' },
  { id: 'full', label: 'Full access', detail: 'Runs every tool, web access included, without asking' }
] as const

export type Level = (typeof LEVELS)[number]['id']

const KEY = 'opm.permissionLevel'
const isLevel = (v: unknown): v is Level => LEVELS.some((l) => l.id === v)

export function savedLevel(): Level {
  try {
    const v = localStorage.getItem(KEY)
    return isLevel(v) ? v : 'ask'
  } catch {
    return 'ask' // storage unavailable: the extension's own default
  }
}

export function saveLevel(level: Level): void {
  try {
    localStorage.setItem(KEY, level)
  } catch {
    // Quota or disabled storage: remembering is a convenience; the level still applies to the session.
  }
}
