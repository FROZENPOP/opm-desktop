import { open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export const MAX_BYTES = 2 * 1024 * 1024
const SNIFF_BYTES = 8 * 1024
/** The one answer for every path outside the session folder, so the renderer can't probe what exists there. */
export const OUTSIDE = 'That path is outside the session folder.'

/** True when `child` is `root` or inside it. Case-insensitive on Windows (path.relative is). */
function isInside(root: string, child: string): boolean {
  const rel = relative(root, child)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/** Text from file bytes: UTF-8 (BOM stripped) or UTF-16 with a BOM; undefined for binary. */
export function decode(buf: Buffer): string | undefined {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf)
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf)
  if (buf.subarray(0, SNIFF_BYTES).includes(0)) return undefined
  return new TextDecoder('utf-8').decode(buf) // strips a UTF-8 BOM
}

/** Read a text file for the right pane. `path` is resolved against `cwd` and must stay inside it, symlinks followed. */
export async function readFile(cwd: string, path: string): Promise<{ text: string } | { error: string }> {
  try {
    if (typeof path !== 'string' || path === '' || path.includes('\0')) return { error: 'Not a valid file path.' }
    // Lexical check first: nothing outside cwd (other drives, UNC shares) is touched before it is refused.
    const lexical = resolve(cwd, path)
    if (!isInside(resolve(cwd), lexical)) return { error: OUTSIDE }
    const root = await realpath(cwd)
    let real: string
    try {
      real = await realpath(lexical)
    } catch {
      // Missing: judge it by its deepest existing ancestor, so a link pointing outside answers OUTSIDE whether or not
      // its target exists (no existence oracle for outside paths).
      let dir = dirname(lexical)
      for (;;) {
        try {
          if (!isInside(root, await realpath(dir))) return { error: OUTSIDE }
          break
        } catch {
          if (dirname(dir) === dir) break
          dir = dirname(dir)
        }
      }
      return { error: `${path} does not exist.` }
    }
    if (!isInside(root, real)) return { error: OUTSIDE } // a symlink or junction pointing out
    // ponytail: check-then-open by path races a swap to a symlink between realpath and open. Acceptable for a local
    // single-user app; upgrade path: open first, then verify the handle's real path (e.g. GetFinalPathNameByHandle).
    let fh
    try {
      fh = await open(real, 'r')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EISDIR') return { error: `${path} is a folder, not a file.` }
      throw e
    }
    try {
      // Checks on the open handle, and a bounded read: a file swapped or grown after realpath can't get past the cap.
      const st = await fh.stat()
      if (st.isDirectory()) return { error: `${path} is a folder, not a file.` }
      if (!st.isFile()) return { error: `${path} is not a regular file.` }
      const tooLarge = { error: `${path} is too large to show (over 2 MB).` }
      if (st.size > MAX_BYTES) return tooLarge
      const buf = Buffer.alloc(MAX_BYTES + 1)
      let n = 0
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
        if (bytesRead === 0) break
        n += bytesRead
      }
      if (n > MAX_BYTES) return tooLarge
      const text = decode(buf.subarray(0, n))
      return text === undefined ? { error: `${path} looks like a binary file.` } : { text }
    } finally {
      await fh.close()
    }
  } catch (e) {
    return { error: `Could not read ${path}: ${e instanceof Error ? e.message : String(e)}` }
  }
}
