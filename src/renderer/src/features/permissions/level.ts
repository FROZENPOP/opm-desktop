// The permission level the app remembers (localStorage) and sends to every session as `/opm-permissions <level>`.
import type { PermissionLevel } from '../../../../shared/ipc'
import { errorMessage, usePiStore } from '../../store'
import { isLevel, savedLevel, saveLevel } from '../../store/permission-level'
import { sendLevel } from './api'

export { savedLevel }

export const LEVELS = [
  { id: 'read-only', label: 'Read only', detail: 'Reads and searches; asks before web access; never edits or runs commands' },
  { id: 'ask', label: 'Ask', detail: 'Asks before every edit, command or other tool' },
  { id: 'auto-edit', label: 'Auto-accept edits', detail: 'Edits inside the folder freely; asks for the rest' },
  { id: 'full', label: 'Full access', detail: 'Runs every tool, web access included, without asking' }
] as const satisfies readonly { id: PermissionLevel; label: string; detail: string }[]

export type Level = PermissionLevel

type Listener = (level: Level, error?: string) => void
const listeners = new Set<Listener>()

/** Hears every applyLevel: the level at once, then again with an error if a session refused it. */
export function onLevel(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Tells main the level, for the sessions a phone opens (remote control on or off). Main goes by the order in which
 * the window's calls arrive, so a change is told before it goes to the sessions, never after their answers.
 */
export const tellMain = (level: Level = savedLevel()): Promise<void> => window.pi.setRemoteLevel?.(level) ?? Promise.resolve()

/**
 * The app's level setter (the chip, and `/permissions <level>` typed in the composer): remember it and send
 * `/opm-permissions <level>` to every open session, since the level is app-wide.
 */
/** Resolves to the error when a session refused the level. */
export async function applyLevel(level: Level): Promise<string | undefined> {
  saveLevel(level)
  listeners.forEach((l) => l(level))
  const told = tellMain(level).then(
    () => undefined,
    (e: unknown) => `Couldn't set the phone's permissions to ${level}: ${errorMessage(e)}`
  )
  const keys = Object.values(usePiStore.getState().sessions)
    .filter((s) => s.status !== 'exited')
    .map((s) => s.key)
  const errors = await Promise.all(
    keys.map(async (k) => {
      try {
        const r = await sendLevel(k, level)
        return r.ok ? undefined : r.error
      } catch (e) {
        return e instanceof Error ? e.message : String(e)
      }
    })
  )
  const failed = errors.filter((e) => e !== undefined)
  if (failed.length) {
    const where = keys.length > 1 ? ` in ${failed.length} of ${keys.length} sessions` : ''
    const error = `Couldn't set permissions to ${level}${where}: ${failed[0]}`
    listeners.forEach((l) => l(level, error))
    return error
  }
  const untold = await told
  if (untold) listeners.forEach((l) => l(level, untold))
  return untold
}

/**
 * For callers outside this feature that hold a typed string: false when it is not a level, else applies it and
 * resolves to the error, if any (the caller shows it too: the chip may not be on screen).
 */
export const applyLevelText = (text: string): false | Promise<string | undefined> => isLevel(text) && applyLevel(text)
