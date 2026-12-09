// Pi's commands for the composer's slash list: get_commands once per session, cached until its Pi exits.
import type { SessionKey } from '../../../../shared/ipc'

export interface PiCommand {
  name: string
  description?: string
  source: 'extension' | 'prompt' | 'skill'
}

/** The app's own aliases (`/opm-permissions`, `/opm-undo`): Pi still lists them, the owner never sees them. */
export const isHidden = (c: PiCommand): boolean => c.name.startsWith('opm-')

const cache = new Map<SessionKey, Promise<PiCommand[]>>()

/** Pi's full list (hidden names included); rejects with Pi's error. A failure is not cached, so the next open asks again. */
export function loadCommands(key: SessionKey): Promise<PiCommand[]> {
  let p = cache.get(key)
  if (!p) {
    p = window.pi.send<{ commands: PiCommand[] }>(key, { type: 'get_commands' }).then((r) => {
      if (!r.ok) throw new Error(r.error)
      return r.data.commands
    })
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return p
}

/** Its Pi is gone: a restarted Pi may load other extensions, prompts and skills. */
export const forgetCommands = (key: SessionKey): boolean => cache.delete(key)

export const optionId = (listId: string, i: number): string => `${listId}-o${i}`

/** The text after `/` up to the first space, while the box is only `/name` (no space yet); otherwise undefined. */
export const slashQuery = (draft: string): string | undefined => /^\/(\S*)$/.exec(draft)?.[1]

/** Names starting with the query first, then names containing it, each alphabetical; case-insensitive. */
export function filterCommands(commands: PiCommand[], query: string): PiCommand[] {
  const q = query.toLowerCase()
  const byName = (a: PiCommand, b: PiCommand): number => a.name.localeCompare(b.name)
  const shown = commands.filter((c) => !isHidden(c))
  const starts = shown.filter((c) => c.name.toLowerCase().startsWith(q)).sort(byName)
  const contains = shown.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q)).sort(byName)
  return [...starts, ...contains]
}

// The permission levels the opm-permissions extension accepts (features don't import each other).
const LEVELS = ['read-only', 'ask', 'auto-edit', 'full']

/** The level in `/permissions <level>` when it is a valid one; anything else is sent to Pi as typed. */
export const permissionsLevel = (text: string): string | undefined => {
  const level = /^\/permissions\s+(\S+)$/.exec(text.trim())?.[1]
  return level && LEVELS.includes(level) ? level : undefined
}
