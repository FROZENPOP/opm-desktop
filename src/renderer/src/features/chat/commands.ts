// Pi's commands for the composer's slash list: get_commands once per session, cached until its Pi exits or the
// session closes.
import type { SessionKey } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import { APP_COMMANDS, isAppCommand } from './builtins'

export interface PiCommand {
  name: string
  description?: string
  /** 'app': one of the app's own commands (builtins.ts), handled in the app and never sent to Pi. */
  source: 'extension' | 'prompt' | 'skill' | 'app'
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

// A closed session's list goes, and so does an exited one's: a restarted Pi may load other extensions and skills.
usePiStore.subscribe((s) => {
  for (const key of cache.keys()) {
    const status = s.sessions[key]?.status
    if (status === undefined || status === 'exited') cache.delete(key)
  }
})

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

/** The one argument of `/permissions <level>`, or undefined for any other message. */
export const permissionsArg = (text: string): string | undefined => /^\/permissions\s+(\S+)$/.exec(text.trim())?.[1]

/** The slash list: the app's commands first, then Pi's (minus hidden ones and any an app command shadows). */
export const slashItems = (pi: PiCommand[] | undefined, query: string): PiCommand[] => [
  ...filterCommands([...APP_COMMANDS], query),
  ...filterCommands((pi ?? []).filter((c) => !isAppCommand(c.name)), query)
]
