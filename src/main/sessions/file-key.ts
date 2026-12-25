import { realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

const real = new Map<string, string>()

/** The folder's real path: links, 8.3 names and mapped letters followed. One that doesn't exist (yet) stays as given. */
function realDir(dir: string): string {
  let r = real.get(dir)
  if (r === undefined) {
    try {
      r = realpathSync.native(dir)
    } catch {
      return dir
    }
    real.set(dir, r)
  }
  return r
}

/**
 * One spelling per session file, to compare by and never to open: the window, the sessions list, a moved session and
 * Pi's get_state can each write the same path differently. The file itself need not exist: Pi writes a new session's
 * only with the first answer. Windows and macOS don't tell letter case apart, as in opm-permissions' `fold`.
 */
export function fileKey(file: string, platform: NodeJS.Platform = process.platform): string {
  const path = resolve(file)
  const key = join(realDir(dirname(path)), basename(path))
  if (platform === 'win32') return key.toLowerCase()
  return platform === 'darwin' ? key.normalize('NFC').toLowerCase() : key
}
