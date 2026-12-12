import { createContext } from 'react'
import type { SessionKey } from '../../../../shared/ipc'

/** The session a reply belongs to, and whether it is still streaming (then no image is read). */
export const ReplyImageContext = createContext<{ sessionKey?: SessionKey; streaming: boolean }>({ streaming: false })

/**
 * The path to ask main for when `src` names a local file (relative, drive path, `\\` path or `file:` URL), else
 * undefined (http, data and other schemes, `//host`). Markdown percent-encodes srcs; a `file:` URL main decodes itself.
 */
export function localImagePath(src: string | undefined): string | undefined {
  if (!src) return undefined
  if (/^file:/i.test(src)) return src
  let path = src
  try {
    path = decodeURIComponent(src)
  } catch {
    // keep it as written
  }
  if (/^[a-z]:[\\/]/i.test(path) || path.startsWith('\\')) return path
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) return undefined
  return path
}
