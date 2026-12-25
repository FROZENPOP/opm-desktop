// The app-wide permission level as remembered (localStorage), and the command that gives it to a session's Pi. Here
// and not in features/permissions because the store sends it again when Pi has lost it (see `relevel`).
import { PERMISSION_LEVELS, type PermissionLevel, type RpcCommandInput, type RpcResult } from '../../../shared/ipc'

const KEY = 'opm.permissionLevel'
export const isLevel = (v: unknown): v is PermissionLevel => PERMISSION_LEVELS.some((l) => l === v)

export function savedLevel(): PermissionLevel {
  try {
    const v = localStorage.getItem(KEY)
    return isLevel(v) ? v : 'ask'
  } catch {
    return 'ask' // storage unavailable: the extension's own default
  }
}

export function saveLevel(level: PermissionLevel): void {
  try {
    localStorage.setItem(KEY, level)
  } catch {
    // Quota or disabled storage: remembering is a convenience; the level still applies to the session.
  }
}

export const levelCommand = (level: PermissionLevel): RpcCommandInput => ({
  type: 'prompt',
  message: `/opm-permissions ${level}`
})

const disposition = (r: RpcResult<unknown>): unknown =>
  r.ok && typeof r.data === 'object' && r.data !== null && 'disposition' in r.data ? r.data.disposition : undefined

/** Pi ran a prompt as an extension's command instead of giving it to the model. */
export const ranAsCommand = (r: RpcResult<unknown>): boolean => disposition(r) === 'handled'

/**
 * Why a session didn't take the level, from Pi's answer to levelCommand. Pi answers ok to a command it doesn't have
 * too, and gives the text to the model.
 */
export function levelRefusal(r: RpcResult<unknown>): string | undefined {
  if (!r.ok) return r.error
  const d = disposition(r)
  return d === undefined || d === 'handled' ? undefined : "Pi doesn't know the permissions command"
}
