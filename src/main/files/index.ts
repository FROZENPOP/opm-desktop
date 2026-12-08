import { open, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export const MAX_BYTES = 2 * 1024 * 1024
const SNIFF_BYTES = 8 * 1024

/** True when `child` is `root` or inside it (both already real paths). Case-insensitive on Windows. */
function isInside(root: string, child: string): boolean {
  const rel = relative(root, child)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

/** Read a text file for the right pane. `path` is resolved against `cwd` and must stay inside it, symlinks followed. */
export async function readFile(cwd: string, path: string): Promise<{ text: string } | { error: string }> {
  try {
    if (typeof path !== 'string' || path === '' || path.includes('\0')) return { error: 'Not a valid file path.' }
    const root = await realpath(cwd)
    let real: string
    try {
      real = await realpath(resolve(root, path))
    } catch {
      return { error: `${path} does not exist.` }
    }
    if (!isInside(root, real)) return { error: `${path} is outside the session folder.` }
    const st = await stat(real)
    if (st.isDirectory()) return { error: `${path} is a folder, not a file.` }
    if (!st.isFile()) return { error: `${path} is not a regular file.` }
    if (st.size > MAX_BYTES) return { error: `${path} is too large to show (${(st.size / 1024 / 1024).toFixed(1)} MB, limit 2 MB).` }
    const fh = await open(real, 'r')
    try {
      const buf = await fh.readFile()
      if (buf.subarray(0, SNIFF_BYTES).includes(0)) return { error: `${path} looks like a binary file.` }
      return { text: buf.toString('utf8') }
    } finally {
      await fh.close()
    }
  } catch (e) {
    return { error: `Could not read ${path}: ${e instanceof Error ? e.message : String(e)}` }
  }
}
