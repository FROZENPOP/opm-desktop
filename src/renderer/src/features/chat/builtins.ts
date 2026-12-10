// The app's own slash commands: Pi's built-in commands live in its terminal UI and don't exist in RPC mode, so the
// app implements the useful ones. They list above Pi's commands and hide a Pi command of the same name.
import type { SessionState, UiMessage } from '../../store'
import type { PiCommand } from './commands'

/** Shell actions the composer's commands use; the app shell passes them in. */
export interface AppActions {
  newSession(): void
  openModelMenu(): void
  /** Show the sidebar and focus its search (Ctrl+K). */
  focusSearch(): void
  /** Show the right pane with Context and Environment expanded. */
  showSession(): void
  openSettings(focus?: 'instructions'): void
  setTheme(mode: ThemeName): Promise<void>
  /** Quit the app the tray's way. */
  quit(): void
}

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemeName = (typeof THEMES)[number]

/** name, the one line the slash list and /help show. */
export const APP_COMMANDS: readonly PiCommand[] = [
  { name: 'rename', description: 'Rename this session', source: 'app' },
  { name: 'name', description: 'Rename this session', source: 'app' },
  { name: 'compact', description: 'Compact the conversation, with optional instructions', source: 'app' },
  { name: 'fork', description: 'Continue from an earlier message in a new session', source: 'app' },
  { name: 'clone', description: 'Continue in a copy of this session', source: 'app' },
  { name: 'export', description: 'Save the session as an HTML file', source: 'app' },
  { name: 'copy', description: 'Copy the last reply', source: 'app' },
  { name: 'tree', description: 'Show the session as a tree', source: 'app' },
  { name: 'new', description: 'Start a new session in this folder', source: 'app' },
  { name: 'clear', description: 'Start a new session in this folder', source: 'app' },
  { name: 'model', description: 'Choose the model', source: 'app' },
  { name: 'resume', description: 'Search your sessions', source: 'app' },
  { name: 'session', description: 'Show context and session details', source: 'app' },
  { name: 'settings', description: 'Open Settings', source: 'app' },
  { name: 'instructions', description: "Edit Pi's instructions", source: 'app' },
  { name: 'theme', description: 'Set the theme: system, light or dark', source: 'app' },
  { name: 'reload', description: 'Restart Pi to load changed instructions, extensions and skills', source: 'app' },
  { name: 'help', description: 'Show commands and keyboard shortcuts', source: 'app' },
  { name: 'hotkeys', description: 'Show commands and keyboard shortcuts', source: 'app' },
  { name: 'quit', description: 'Quit OPM Desktop', source: 'app' },
  { name: 'exit', description: 'Quit OPM Desktop', source: 'app' }
]

const APP_NAMES = new Set(APP_COMMANDS.map((c) => c.name))
export const isAppCommand = (name: string): boolean => APP_NAMES.has(name)

/** These change the session, so they wait for a run to finish (like extension commands). */
export const CHANGES_SESSION: ReadonlySet<string> = new Set(['compact', 'fork', 'clone', 'reload'])

/** `/name rest` → { name, arg } (arg trimmed, '' when absent); anything else → undefined. */
export function parseCommand(text: string): { name: string; arg: string } | undefined {
  const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return m ? { name: m[1], arg: (m[2] ?? '').trim() } : undefined
}

/** 150000 → 150K, 3200 → 3.2K, 1500000 → 1.5M, 950 → 950. */
export function shortTokens(n: number): string {
  const fmt = (v: number, unit: string): string => `${Number(v.toFixed(v < 10 ? 1 : 0))}${unit}`
  if (n >= 1e6) return fmt(n / 1e6, 'M')
  if (n >= 1e3) return fmt(n / 1e3, 'K')
  return String(Math.round(n))
}

export const compactionLine = (c: NonNullable<SessionState['compaction']>): string =>
  c.after === undefined ? `Compacted from ${shortTokens(c.before)} tokens` : `Compacted: ${shortTokens(c.before)} → ${shortTokens(c.after)} tokens`

/** The text of a user message, its text blocks joined with spaces (as the session index reads it). */
export function userText(m: UiMessage): string | undefined {
  if (m.role !== 'user') return undefined
  if (typeof m.content === 'string') return m.content
  return m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ')
}

/** The title the sidebar shows: the name, else the first user message (as the session index trims it), else "New session". */
export function sessionTitle(s: SessionState): string {
  if (s.name) return s.name
  for (const m of s.messages) {
    const t = userText(m)?.trim().replace(/\s+/g, ' ')
    if (t) return t.slice(0, 120)
  }
  return 'New session'
}
