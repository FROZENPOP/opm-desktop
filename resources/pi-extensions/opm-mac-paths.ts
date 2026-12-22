// Which paths on macOS lead to a network volume, decided without touching them. Used by opm-permissions.ts.
// Contract: ARCHITECTURE.md, v12 "mac-ext". Node built-ins only.
import { execFileSync } from 'node:child_process'
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { posix } from 'node:path'

/** Characters HFS+ ignores in names: `.g\u200cit` opens `.git` on such a volume (git refuses the same list). */
const IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g

/** Georgian capitals, whose small letters differ between HFS+ (U+10D0) and newer Unicode (U+2D00): all become U+10D0. */
const oldGeorgian = (c: string): string => String.fromCharCode(c.charCodeAt(0) - (c < '\u2d00' ? 0x10a0 : 0x2d00) + 0x10d0)

/**
 * A name or path in the one form shared by every spelling a macOS volume opens as the same name: any letter case, any
 * Unicode normal form, and full case folding (`id_r\u017fa` opens `id_rsa`, `pip\ufb01le.lock` `pipfile.lock`, and
 * both \u00df and \u1e9e `ss`). Lower case first, since \u1e9e has no upper case; then upper, which spells out \u00df and the
 * ligatures. Covers APFS, HFS+, exFAT and FAT; it may join names a volume keeps apart, which only asks more.
 */
export const foldMac = (s: string): string =>
  s
    .normalize('NFD')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
    .replace(IGNORED, '')
    .replaceAll('\u03c2', '\u03c3')
    .replace(/[\u10a0-\u10c5\u2d00-\u2d25]/g, oldGeorgian)

/** Two slashes or backslashes as typed: a share's name in the form other systems use. */
export const startsWithTwoSlashes = (p: string): boolean => /^[\\/]{2}/.test(p)

export interface Mount {
  /** The mount point as `pathKey` gives it. */
  key: string
  network: boolean
}

/** FUSE is here because sshfs and the like are often mounted with `-o local`, which sets the local flag. */
const NETWORK_TYPE = /^(smbfs|nfs|afpfs|webdav|ftp|.*fuse.*)$/i

const DATA = '/system/volumes/data'

/**
 * The folded path, without the `/System/Volumes/Data` in front: `/Volumes/x` and `/System/Volumes/Data/Volumes/x` are
 * the same folder (firmlinks), and neither realpath nor the mount table says so.
 */
const pathKey = (p: string): string => foldMac(p).replace(/^(\/system\/volumes\/data(?=\/|$))+/, '') || '/'

/** True when `key` is `top` or below it. */
const holds = (top: string, key: string): boolean => top === '/' || key === top || key.startsWith(`${top}/`)

/**
 * The mounts in /sbin/mount's output, `<source> on <mount point> (<type>, <flags>)`. Undefined when a line can't be
 * read for certain or there is no line for `/`: then nobody knows what is a share, and every path counts as one.
 */
export function parseMounts(text: string): Mount[] | undefined {
  const mounts: Mount[] = []
  for (const line of text.split('\n').filter(Boolean)) {
    const m = /^(.*) \(([^()]*)\)$/.exec(line)
    if (!m || line.includes('\ufffd')) return undefined
    const flags = m[2].split(', ')
    const network = NETWORK_TYPE.test(flags[0]) || !flags.slice(1).includes('local')
    // Both names may hold " on /" themselves; then there is no telling where the mount point starts.
    const points = m[1].split(/ on (?=\/)/)
    if (points.length !== 2) return undefined
    mounts.push({ key: pathKey(points[1]), network })
  }
  return mounts.some((m) => m.key === '/') ? mounts : undefined
}

const MAX_AGE_MS = 5_000
let cached: { at: number; mounts: Mount[] | undefined } | undefined

/** Where the mount table comes from. /sbin/mount lists what the kernel knows; it never asks a server. Mutable for tests only. */
export const MOUNT_TABLE = {
  read: (): string => execFileSync('/sbin/mount', { encoding: 'utf8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore'] })
}

/** Reads the table again on the next question: a tool may have mounted something. */
export const forgetMounts = (): void => void (cached = undefined)

/** The mount table, at most 5 s old; undefined when it can't be read. */
function mounts(): Mount[] | undefined {
  const age = cached ? Date.now() - cached.at : -1
  if (cached && age >= 0 && age < MAX_AGE_MS) return cached.mounts
  let text = ''
  try {
    text = MOUNT_TABLE.read()
  } catch {
    // parseMounts('') is undefined
  }
  cached = { at: Date.now(), mounts: parseMounts(text) }
  return cached.mounts
}

/**
 * Always network, mounted or not: opening a name under /net or /Network makes the automounter contact that host. The
 * other three are the kernel's own aliases for any file (`/.vol/<device>/<inode>`, `/.nofollow/<path>`), which would
 * hide a share or a protected name.
 */
const ALWAYS = ['/net', '/network', '/.vol', '/.nofollow', '/.resolve']

/** True when `path` (absolute, links not followed) is on a network volume. Compares text only. */
export function onNetworkVolume(path: string): boolean {
  const key = pathKey(path)
  const table = mounts()
  if (!table || ALWAYS.some((top) => holds(top, key))) return true
  let best: Mount | undefined
  for (const m of table) {
    if (!holds(m.key, key)) continue
    if (!best || m.key.length > best.key.length || (m.key.length === best.key.length && m.network)) best = m
  }
  return best?.network ?? false
}

/**
 * True when a network volume is mounted below `dir` (a real path), or directly in it. Every mount is below
 * /System/Volumes/Data too, so a walk from /System reaches them all.
 */
export function hasNetworkMount(dir: string, where: 'below' | 'directly'): boolean {
  const key = pathKey(dir)
  const table = mounts()
  if (!table) return true
  return table.some((m) => m.network && (where === 'below' ? holds(key, m.key) || holds(key, DATA + m.key) : posix.dirname(m.key) === key))
}

/** The network mounts as one string, for cache keys: a scan made before a share was mounted says nothing after. */
export const networkMounts = (): string => (mounts() ?? []).filter((m) => m.network).map((m) => m.key).sort().join('\0')

/** `value` seen from the folder `base`, with its `..` and leading slashes kept: only walkMac may collapse those. */
export const from = (base: string, value: string): string => (/^[\\/]{2}|^\//.test(value) ? value : `${base}/${value}`)

/**
 * Follows an absolute path the way the kernel does, one name at a time (`..` after a link leaves the link's target),
 * and checks each name against the mount table before lstat or readlink looks at it. Gives the path with its links
 * followed, up to the first name on a network volume; undefined for a link loop or a name that can't be read.
 */
export function walkMac(path: string): { network: boolean; path: string } | undefined {
  if (startsWithTwoSlashes(path)) return { network: true, path }
  const todo = path.split('/').filter(Boolean)
  let cur = '/'
  let missing = false
  let links = 0
  for (let name = todo.shift(); name !== undefined; name = todo.shift()) {
    if (name === '.') continue
    if (name === '..') {
      cur = posix.dirname(cur)
      missing = false
      continue
    }
    const next = posix.join(cur, name)
    if (onNetworkVolume(next)) return { network: true, path: [next, ...todo].join('/') }
    if (!missing) {
      try {
        if (lstatSync(next).isSymbolicLink()) {
          const target = readlinkSync(next)
          if (target.includes('\ufffd')) return undefined // not text: the kernel follows other bytes than these
          if (++links > 40) return undefined
          if (startsWithTwoSlashes(target)) return { network: true, path: [target, ...todo].join('/') }
          if (target.startsWith('/')) cur = '/'
          todo.unshift(...target.split('/').filter(Boolean))
          continue
        }
      } catch (e) {
        if (!['ENOENT', 'ENOTDIR'].includes(String((e as NodeJS.ErrnoException).code))) return undefined
        missing = true
      }
    }
    cur = next
  }
  return { network: onNetworkVolume(cur), path: cur }
}

/** Thrown instead of touching a path that is, or may be, on a network volume. The gate answers it by asking. */
export class NetworkPathError extends Error {}

/**
 * What to give the file system for `path`: the same place without links, known to be local. Throws NetworkPathError
 * when it isn't. `real`: the caller knows no part of the path is a link (a tree walked from a real folder).
 */
export function localPath(path: string, real = false): string {
  const walked = real ? { network: onNetworkVolume(path), path } : walkMac(path)
  if (!walked || walked.network) throw new NetworkPathError(path)
  return walked.path
}

/**
 * The real path, in the letter case the volume stores, of the part that exists, plus the rest. For a path that leads
 * to a network volume it is where the walk stopped, never opened. Undefined when walkMac can't tell.
 */
export function realMac(path: string): string | undefined {
  const walked = walkMac(path)
  if (!walked || walked.network) return walked?.path
  let rest = ''
  for (let p = walked.path; ; p = posix.dirname(p)) {
    try {
      return posix.join(realpathSync.native(p), rest)
    } catch {
      if (p === '/') return walked.path
      rest = posix.join(posix.basename(p), rest)
    }
  }
}
