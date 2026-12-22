import { open, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_BYTES = 2 * 1024 * 1024
const SNIFF_BYTES = 8 * 1024
/** The one answer for every path outside the session folder, so the renderer can't probe what exists there. */
export const OUTSIDE = 'That path is outside the session folder.'

/**
 * `\\host\…`, `//host/…`, `\\?\UNC\…`, `\\?\GLOBALROOT\…`, `\\wsl$\…`, `\\wsl.localhost\…`: any path starting with
 * two slashes, except the local device forms on a drive letter or volume (`\\?\C:\…`, `\\.\Volume{…}\…`). Every other
 * device form (UNC, GLOBALROOT, a device name) counts, so it is refused before anything touches it. macOS has no
 * device forms, so there every such path counts.
 */
export function isNetworkPath(p: string, platform: NodeJS.Platform = process.platform): boolean {
  const device = platform !== 'darwin' && /^[\\/]{2}[?.][\\/](.*)$/s.exec(p)
  if (device) return !/^([a-z]:([\\/]|$)|volume\{[0-9a-f-]+\}([\\/]|$))/i.test(device[1])
  return /^[\\/]{2}/.test(p)
}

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

/**
 * Read a regular file of at most `max` bytes. `path` is resolved against `cwd` and must stay inside it, symlinks and
 * junctions followed. Errors name `path`; `tooLarge` is the message for a file over `max`.
 */
async function readInside(
  cwd: string,
  path: string,
  max: number,
  tooLarge: string
): Promise<{ buf: Buffer } | { error: string }> {
  try {
    if (typeof path !== 'string' || path === '' || path.includes('\0')) return { error: 'Not a valid file path.' }
    // macOS would read \\host\… or //host/… as some local path; Windows would contact the host.
    if (isNetworkPath(path)) return { error: OUTSIDE }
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
      if (st.size > max) return { error: tooLarge }
      const buf = Buffer.alloc(max + 1)
      let n = 0
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
        if (bytesRead === 0) break
        n += bytesRead
      }
      if (n > max) return { error: tooLarge }
      return { buf: buf.subarray(0, n) }
    } finally {
      await fh.close()
    }
  } catch (e) {
    return { error: `Could not read ${path}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

/** Read a text file for the right pane. `path` is resolved against `cwd` and must stay inside it, symlinks followed. */
export async function readFile(cwd: string, path: string): Promise<{ text: string } | { error: string }> {
  const r = await readInside(cwd, path, MAX_BYTES, `${path} is too large to show (over 2 MB).`)
  if ('error' in r) return r
  const text = decode(r.buf)
  return text === undefined ? { error: `${path} looks like a binary file.` } : { text }
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** The image type from the file's first bytes (never its extension): png, jpeg, gif or webp. */
export function sniffImage(b: Buffer): string | undefined {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  const head = b.subarray(0, 12).toString('latin1')
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  return undefined
}

/**
 * Read an image a reply refers to: a path relative to `cwd`, an absolute path, or a `file:` URL without a host.
 * Same containment as readFile; at most 10 MB; png, jpeg, gif or webp by content.
 */
export async function readImage(cwd: string, src: string): Promise<{ data: string; mimeType: string } | { error: string }> {
  let path = src
  if (typeof src === 'string' && /^file:/i.test(src)) {
    try {
      const url = new URL(src)
      if (url.host !== '') return { error: OUTSIDE } // file://host/… is a network share
      path = fileURLToPath(url)
    } catch {
      return { error: 'Not a valid file path.' }
    }
  }
  const r = await readInside(cwd, path, MAX_IMAGE_BYTES, `${src} is too large to show (over 10 MB).`)
  if ('error' in r) return r
  const mimeType = sniffImage(r.buf)
  if (!mimeType) return { error: `${src} isn't a PNG, JPEG, GIF or WebP image.` }
  return { data: r.buf.toString('base64'), mimeType }
}
