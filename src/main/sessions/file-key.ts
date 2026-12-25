import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { isNetworkPath } from '../files'
import { sessionsRoot } from './root'

export interface FileKeyDeps {
  platform: NodeJS.Platform
  root: string
  realpath(path: string): string
}

const realRoots = new Map<string, string>()

/** The sessions folder's real path. One that doesn't exist yet, or is on a share, stays as given. */
function realRoot({ root, platform, realpath }: FileKeyDeps): string {
  if (isNetworkPath(root, platform)) return root
  let real = realRoots.get(root)
  if (real === undefined) {
    try {
      real = realpath(root)
    } catch {
      return root
    }
    realRoots.set(root, real)
  }
  return real
}

/**
 * One spelling per session file, to compare by and never to open: the window, the sessions list and Pi's get_state can
 * each write the same path differently, and a moved session comes with the real path of the sessions folder.
 *
 * It never looks at `file` on disk: that would contact a share before anything has refused it, and send it the Windows
 * sign-in hash. Only the app's own sessions folder is resolved, which the app reads anyway; nothing in it that is a
 * link is listed. Windows and macOS don't tell letter case apart, as in opm-permissions' `fold`.
 */
export function fileKey(file: string, over: Partial<FileKeyDeps> = {}): string {
  const deps: FileKeyDeps = { platform: process.platform, root: sessionsRoot(), realpath: realpathSync.native, ...over }
  const { platform, root } = deps
  if (isNetworkPath(file, platform)) return file
  const path = platform === 'win32' ? win32 : posix
  const fold = (p: string): string => {
    const abs = path.resolve(p)
    return platform === 'win32' ? abs.toLowerCase() : platform === 'darwin' ? abs.normalize('NFC').toLowerCase() : abs
  }
  const key = fold(file)
  const real = fold(realRoot(deps))
  return key.startsWith(real + path.sep) ? fold(root) + key.slice(real.length) : key
}
