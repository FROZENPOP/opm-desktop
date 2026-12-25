// Permission levels for OPM Desktop: a gate on Pi's tool calls that asks through extension UI dialogs.
// A gate, not a sandbox. Contract: ARCHITECTURE.md, "Bundled Pi extensions". Imports only types and Node built-ins.
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolCallEventResult, ToolResultEvent } from '@earendil-works/pi-coding-agent'
import {
  NetworkPathError, foldMac, forgetMounts, from, hasNetworkMount, localPath, networkMounts, realMac, startsWithTwoSlashes, walkMac
} from './opm-mac-paths'

const isMac = process.platform === 'darwin'

// How the checks below read folders and files. On macOS localPath decides first, on the path the system will really
// open, and throws NetworkPathError instead of touching a share; nothing on macOS calls node:fs any other way, except
// walkMac and realMac, which check each name themselves. `real`: no part of the path is a link.
const readDir = (dir: string, real = false): Dirent[] => readdirSync(isMac ? localPath(dir, real) : dir, { withFileTypes: true })
const readText = (file: string, real = false): string => readFileSync(isMac ? localPath(file, real) : file, 'utf8')
const statOf = (p: string): Stats | undefined => statSync(isMac ? localPath(p) : p, { throwIfNoEntry: false })

/** For a catch that reads "can't be read" as harmless: a share is not. */
function rethrowNetwork(e: unknown): void {
  if (e instanceof NetworkPathError) throw e
}

export const LEVELS = ['read-only', 'ask', 'auto-edit', 'full'] as const
export type Level = (typeof LEVELS)[number]

// subagent counts as a read tool: its helpers only get read-only tools. move_session asks the user itself.
const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'subagent', 'move_session'])
// Read tools whose `path` (default: cwd) is checked for network paths.
const READ_PATH_TOOLS = new Set(['read', 'grep', 'find', 'ls'])
const EDIT_TOOLS = new Set(['edit', 'write'])
// Bundled opm-web tools: ask at every level but full, read-only included.
const WEB_TOOLS = new Set(['web_search', 'web_fetch'])

export const ALLOW_ONCE = 'Allow once'
export const DENY = 'Deny'
export const allowForSession = (tool: string): string => `Allow ${tool} for this session`

/** The path the way Pi's tools resolve it (leading @, Git Bash drive paths, ~, file:// URLs), then absolute. */
export function resolveToolPath(input: string, cwd: string): string {
  let p = input.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
  if (p.startsWith('@')) p = p.slice(1)
  if (process.platform === 'win32' && p.startsWith('/') && !p.startsWith('//') && !p.includes('\\')) {
    const m = p.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i)
    if (m) p = `${m[1].toUpperCase()}:\\${m[2]?.replaceAll('/', '\\') ?? ''}`
  }
  if (p === '~') p = homedir()
  else if (p.startsWith('~/') || (process.platform === 'win32' && p.startsWith('~\\'))) p = join(homedir(), p.slice(2))
  else if (/^file:\/\//.test(p)) p = fileURLToPath(p)
  // resolve() would turn `//host/share` into `/host/share` here, and `\\host` into a file name. Kept, it is a network path.
  if (isMac && startsWithTwoSlashes(p)) return p
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p)
}

/**
 * `\\host\…`, `//host/…`, `\\?\UNC\…` and every other device path except a local drive's (`\\?\C:\…`, `\\.\C:\…`).
 * macOS has no device paths: there it is anything that starts with two slashes or backslashes.
 */
export const isNetworkPath = (p: string): boolean => isMac ? startsWithTwoSlashes(p) : /^[\\/]{2}(?![?.][\\/][a-z]:)/i.test(p)

/**
 * Windows: a name in `p` (absolute) that ends in a dot or a space. Some calls drop those (rg, fd and realpath open
 * `link` for `link.`) and others don't (lstat looks for `link.`), so what the path leads to can't be told.
 */
const isAmbiguous = (p: string): boolean => process.platform === 'win32' && /[. ](?:[\\/]|$)/.test(p)

function readlinkOrUndefined(p: string): string | undefined {
  try {
    return readlinkSync(p)
  } catch {
    return undefined
  }
}

const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(String((e as NodeJS.ErrnoException).code))

/**
 * lstat, or 'missing', or 'unreadable' for an entry that exists but can't be stat'ed. Node can't stat or read a
 * junction to a share (lstat says ENOENT, readlink EINVAL), while a missing entry fails both as missing.
 */
function lstatOrMissing(p: string): Stats | 'missing' | 'unreadable' {
  try {
    return lstatSync(p)
  } catch (e) {
    if (!isMissing(e)) return 'unreadable'
    try {
      readlinkSync(p)
    } catch (e2) {
      if (isMissing(e2)) return 'missing'
    }
    return 'unreadable'
  }
}

/**
 * True when `path` (already absolute) is a network path, literally or through a link or junction on the way.
 * Links are followed with lstat/readlink one segment at a time, so a link to a share is caught before anything
 * opens the share (opening one sends DNS and SMB traffic and the Windows sign-in hash). A mapped drive is
 * caught by its real path, which touches only a share the user mapped. An ambiguous path (isAmbiguous)
 * counts as a network path. macOS: opm-mac-paths.ts.
 */
export function isNetwork(path: string): boolean {
  if (isMac) return walkMac(path)?.network ?? true
  let p = path.replace(/^[\\/]{2}[?.][\\/](?=[a-z]:)/i, '')
  for (let hops = 0; hops < 40; hops++) {
    if (isNetworkPath(p) || isAmbiguous(p)) return true
    const { root } = parse(p)
    const parts = p.slice(root.length).split(/[\\/]/).filter(Boolean)
    let cur = root
    let link: string | undefined
    for (let i = 0; i < parts.length && link === undefined; i++) {
      const next = join(cur, parts[i])
      const st = lstatOrMissing(next)
      if (st === 'missing') break
      if (st === 'unreadable') return true
      if (st.isSymbolicLink()) {
        const target = readlinkOrUndefined(next)
        if (target === undefined) return true
        link = join(resolve(cur, target), ...parts.slice(i + 1))
      }
      cur = next
    }
    if (link === undefined) return isNetworkPath(realish(p) ?? '//') // too many links: ask
    p = link
  }
  return true // a link loop: ask rather than guess
}

/**
 * Real path of the nearest existing ancestor plus the rest, so a new file under a junction resolves through it. A
 * dangling link or junction (realpath fails, but Pi's write follows it and creates the target) is followed with
 * readlink, relative to its folder. Undefined after 40 links (a loop or a long chain): callers treat that as the
 * worst case (outside cwd, protected, network), so the call asks.
 */
function realish(p: string, hops = 0): string | undefined {
  if (isMac) return realMac(p)
  if (hops > 40) return undefined
  try {
    return realpathSync.native(p)
  } catch {
    const st = lstatOrMissing(p)
    if (st !== 'missing' && (st === 'unreadable' || st.isSymbolicLink())) {
      const target = readlinkOrUndefined(p)
      return target === undefined ? undefined : realish(resolve(dirname(p), target), hops + 1)
    }
    const parent = dirname(p)
    if (parent === p) return p
    const real = realish(parent, hops)
    return real === undefined ? undefined : join(real, basename(p))
  }
}

/** Names and paths compared without letter case, as Windows and (by default) macOS volumes do. */
const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : isMac ? foldMac(s) : s)

/** The name the system opens for `segment`, lower-cased: on Windows `.git.`, `.git ` and `.git::$INDEX_ALLOCATION` all open `.git`. */
const openedName = (segment: string): string =>
  isMac ? foldMac(segment) : (process.platform === 'win32' ? segment.split(':')[0].replace(/[. ]+$/, '') : segment).toLowerCase()

/** A `.git` or `.pi` segment in any case. */
function isProtectedName(segment: string): boolean {
  const s = openedName(segment)
  return s === '.git' || s === '.pi'
}

/**
 * True when the real path of `path` (already absolute, not a network path) has a `.git` or `.pi` segment: git
 * config and hooks there can run commands later, and Pi loads `.pi` extensions and settings as code on its next start.
 */
function isProtectedPath(path: string): boolean {
  // The literal path too: a planted `.pi` junction to a plain folder still names `.pi`.
  const real = realish(path)
  return real === undefined || [path, real].some((p) => p.split(/[\\/]/).some(isProtectedName))
}

const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'cargo.lock',
  'poetry.lock', 'uv.lock', 'pipfile.lock', 'gemfile.lock', 'composer.lock', 'go.sum'
])

/** A secret or lockfile name, in any case: `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`. */
const isProtectedFileName = (name: string): boolean =>
  name === '.env' || name.startsWith('.env.') || /\.(pem|key|p12|pfx)$/.test(name) || /^id_(rsa|ed25519|ecdsa)/.test(name) || LOCKFILES.has(name)

/**
 * The base name (as written) of `path`'s literal or real form when it is a protected file, else undefined: an edit
 * or write to one asks below full and is never session-allowed. Windows names (`.env.`, `.env::$DATA`) count as what they open.
 */
export function protectedFile(path: string): string | undefined {
  // Windows: realish opens the path, so on a share the name as given has to do. realMac never does.
  const real = !isMac && isNetwork(path) ? path : realish(path)
  if (real === undefined) return `${basename(path)}, a chain of links too long to follow`
  return [path, real].map((p) => basename(p)).find((name) => isProtectedFileName(openedName(name)))
}

/**
 * The paths Pi's `read` tries, in its order (resolveReadPath in Pi's tools/path-utils.js): as given, a narrow
 * no-break space before AM/PM, NFD, curly apostrophe, NFD plus curly apostrophe. Pi opens the first that exists.
 */
function readVariants(p: string): string[] {
  const curly = (s: string): string => s.replace(/'/g, '’')
  const nfd = p.normalize('NFD')
  return [...new Set([p, p.replace(/ (AM|PM)\./gi, ' $1.'), nfd, curly(p), curly(nfd)])]
}

/**
 * True when `dir` has a direct entry that links to a network path, or (macOS) is a mounted share: Pi's `ls` stats
 * every entry. readdir + lstat/readlink only.
 */
function listsNetworkLink(dir: string): boolean {
  if (isMac && hasNetworkMount(realish(dir) ?? dir, 'directly')) return true
  let entries: Dirent[]
  try {
    entries = readDir(dir)
  } catch (e) {
    rethrowNetwork(e)
    return false // not a folder, or missing: ls fails without touching anything
  }
  return entries.some((e) => e.isSymbolicLink() && isNetwork(join(dir, e.name)))
}

/** True when a read tool on `path` (already absolute) would touch a network path, the way Pi's tool resolves and walks it. */
export function touchesNetwork(tool: string, path: string, cwd: string): boolean {
  if (tool === 'read') return readVariants(path).some(isNetwork)
  if (isNetwork(path)) return true
  try {
    return tool === 'ls' ? listsNetworkLink(path) : ignoreFileLinksToNetwork(path, cwd)
  } catch (e) {
    if (e instanceof NetworkPathError) return true
    throw e
  }
}

/** True when `p` is a link (or an entry Node can't stat) that leads to a network path. lstat/readlink only. */
function linksToNetwork(p: string): boolean {
  if (isMac) return isNetwork(p) // a share can also be mounted there, or on a folder above it
  const st = lstatOrMissing(p)
  if (st === 'missing') return false
  return st === 'unreadable' || (st.isSymbolicLink() && isNetwork(p))
}

/** The names rg and fd look at in a folder, following a link: they check whether `.jj` leads somewhere, and read the others. */
const IGNORE_FILES = ['.git', '.jj', '.gitignore', '.ignore', '.rgignore', '.fdignore']

/**
 * The first line of a local text file that `pattern` matches, resolved against each of `bases` (a relative value
 * could be resolved against any of them); empty when there is none.
 */
function pointer(file: string, pattern: RegExp, bases: string[]): string[] {
  let text: string
  try {
    text = readText(file)
  } catch (e) {
    rethrowNetwork(e)
    return []
  }
  const m = pattern.exec(text)
  // rg and fd take the rest of the first line as it is, and a macOS name may end in a space: both readings count.
  const raw = text.split('\n', 1)[0].replace(/\r$/, '')
  const values = [m?.[1], raw.replace(/^gitdir: /, ''), ...(isMac ? [raw] : [])].filter((v): v is string => !!v)
  if (isMac) return values.flatMap((v) => bases.map((base) => from(base, v)))
  // `\??\` is another way to write `\\?\`, which resolve() doesn't know.
  return [...new Set(values.map((v) => v.replace(/^[\\/]\?\?[\\/]/, '\\\\?\\')).flatMap((v) => bases.map((base) => resolve(base, v))))]
}

/** True when `gitdir/info` or `gitdir/info/exclude` (a local git folder rg and fd read) is a link to a network path. */
const infoLinksToNetwork = (gitdir: string): boolean =>
  [join(gitdir, 'info'), join(gitdir, 'info', 'exclude')].some(linksToNetwork)

/**
 * True when `dir/.git` is a file whose `gitdir:` is a network path, or whose local gitdir has a `commondir` that is
 * one: rg and fd follow both to read info/exclude. `.git` may be a link to the file, and the gitdir, its commondir
 * file and the folder that names may each be reached through links: each is known to be local before it is read.
 * A relative value is resolved against `dir` and every one of `bases` (rg resolves it against its own working
 * directory, the search folder; fd against Pi's cwd), and any network result asks: extra asks are fine, misses aren't.
 */
function gitFileToNetwork(dir: string, bases: string[]): boolean {
  /** The folders a local pointer file names; 'network' when the file or one of them is on a share. */
  const follow = (file: string, pattern: RegExp, against: string[]): string[] | 'network' => {
    if (isNetwork(file)) return 'network'
    const real = realish(file)
    if (real === undefined) return 'network'
    const targets = statOf(real)?.isFile() ? pointer(real, pattern, against) : []
    if (targets.some(isNetwork)) return 'network'
    // macOS takes a `..` after a link from the link's target, Windows from the path as written.
    return isMac ? [...new Set(targets.map((t) => realish(t) ?? t))] : targets
  }
  const gitdirs = follow(join(dir, '.git'), /^gitdir:[ \t]*(\S.*?)[ \t]*\r?$/m, [dir, ...bases])
  if (gitdirs === 'network') return true
  return gitdirs.some((gitdir) => {
    const common = follow(join(gitdir, 'commondir'), /^[ \t]*(\S.*?)[ \t]*\r?$/m, [gitdir, ...bases])
    return common === 'network' || [gitdir, ...common].some(infoLinksToNetwork)
  })
}

/** The tree scan's budget: past it, a grep/find asks with TOO_LARGE. Mutable for tests only. */
export const SCAN_BUDGET = { entries: 200_000, ms: 2_000 }
export const TOO_LARGE = 'this folder is too large to check for links to network shares'
export type TreeScan = 'ok' | 'network' | 'too-large'

const PRUNE_FILES = ['.gitignore', '.ignore', '.rgignore', '.fdignore']
/** What ends the reach of a parent's .gitignore: a repo root. rg and fd take `.jj` for one as well (since rg 15). */
const REPO_ROOTS = ['.git', '.jj']
/** rg and fd drop a whole ignore file whose patterns are too big to compile together, from about 90,000 characters. */
const MAX_IGNORE_FILE = 32_768

/**
 * The folder names an ignore file's text plainly ignores: `name`, `name/` (any depth below the file's folder) and
 * `/name`, `/name/` (directly in it), where name is only letters, digits, `.`, `_` and `-`.
 */
function plainIgnored(text: string): { here: string[]; below: string[] } {
  const found = { here: [] as string[], below: [] as string[] }
  // fd, and rg before 16, stop reading at a line that isn't UTF-8.
  if (text.length > MAX_IGNORE_FILE || text.includes('\ufffd')) return found
  // Only `\r\n` ends a line: a last line `name\r` names another folder.
  for (const l of text.replaceAll('\r\n', '\n').split('\n')) {
    // An allow-list, not a deny-list: rg and fd read braces, escapes and trailing spaces in their own ways.
    if (!/^\/?[A-Za-z0-9._-]+\/?$/.test(l)) continue
    const name = l.replace(/^\//, '').replace(/\/$/, '')
    if (name === '.' || name === '..') continue
    ;(l.startsWith('/') ? found.here : found.below).push(name)
  }
  return found
}

/** An ignore file that is a link. rg and fd read what it links to, which may hold a `!` line, so it counts as one. */
const isLinkedIgnoreFile = (e: Dirent): boolean => e.isSymbolicLink() && PRUNE_FILES.includes(fold(e.name))

/**
 * Whether rg and fd take `top` to be inside a repository because of a parent folder. 'yes' only for a `.git`
 * in exactly that case that isn't a link: they don't count another case, or a link that leads nowhere. 'no' only
 * when nothing like it is at or above `top` or any of `bases`: Pi's find looks from the path as given, not the real one.
 */
function repoAbove(top: string, bases: string[]): 'yes' | 'no' | 'unsure' {
  const gitIn = (dir: string): 'yes' | 'no' | 'unsure' => {
    try {
      const found = readDir(dir).filter((e) => fold(e.name) === '.git')
      return found.length === 0 ? 'no' : found.some((e) => e.name === '.git' && !e.isSymbolicLink()) ? 'yes' : 'unsure'
    } catch {
      return 'unsure'
    }
  }
  const upFrom = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...upFrom(dirname(dir))])
  if (upFrom(top).slice(1).some((d) => gitIn(d) === 'yes')) return 'yes'
  return [top, ...bases].every((b) => !isNetwork(b) && upFrom(b).every((d) => gitIn(d) === 'no')) ? 'no' : 'unsure'
}

/** True when the folder (a real path) holds one of the four ignore files with a `!` line. readdir, then reads only files that exist. */
function negates(dir: string): boolean {
  let entries: Dirent[]
  try {
    entries = readDir(dir, true)
  } catch (e) {
    rethrowNetwork(e)
    return false
  }
  if (entries.some(isLinkedIgnoreFile)) return true
  return entries.some((e) => {
    if (!e.isFile() || !PRUNE_FILES.includes(fold(e.name))) return false
    try {
      return readText(join(dir, e.name), true).includes('!')
    } catch (err) {
      rethrowNetwork(err)
      return false
    }
  })
}

/** True when a parent of `top`, up to the drive root, has an ignore file with a `!` line. */
function parentNegates(top: string): boolean {
  for (let d = top, up = dirname(d); up !== d; d = up, up = dirname(d)) if (negates(up)) return true
  return false
}

/**
 * rg and fd read every walked folder's `.git` file (following its gitdir and commondir) and ignore files through
 * links, so the whole tree under a grep/find's search folder is scanned: readdir with file types only, never stat,
 * never following a link or junction (rg and fd don't either). The per-folder checks are the ones above. `top`
 * is a real path; on macOS a share anywhere on the way throws NetworkPathError.
 */
export function scanTree(top: string, bases: string[], tool: 'grep' | 'find' = 'grep', prune = true): TreeScan {
  // A share mounted inside the tree is a plain folder to rg and fd: they walk into it.
  if (isMac && hasNetworkMount(top, 'below')) return 'network'
  const start = Date.now()
  let count = 0
  let above: 'yes' | 'no' | 'unsure' | undefined
  /** Whether this tool honors a .gitignore in a folder; `repo`: a .git was seen there or above it in this tree. */
  const honorsGitignore = (repo: boolean): boolean => {
    if (repo) return true
    above ??= repoAbove(top, bases)
    return above === 'yes' || (tool === 'find' && above === 'no')
  }
  // Each folder carries the plain names ignored at any depth below it, from .gitignore and from .ignore files (null:
  // prune nothing in this subtree, since a `!` line may walk back in), and whether a .git was seen at or above it.
  // rg and fd read parent ignore files too, so a `!` in any of them, up to the drive root, stops all pruning.
  type Below = { git: string[]; ign: string[] } | null
  const start0: Below = prune && !parentNegates(top) ? { git: [], ign: [] } : null
  const stack: { dir: string; below: Below; repo: boolean }[] = [{ dir: top, below: start0, repo: false }]
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { dir } = item
    let entries: Dirent[]
    try {
      entries = readDir(dir, true)
    } catch (e) {
      rethrowNetwork(e)
      continue // a file, missing, or unreadable: rg and fd skip it too
    }
    count += entries.length
    if (count > SCAN_BUDGET.entries || Date.now() - start > SCAN_BUDGET.ms) return 'too-large'
    const isRoot = entries.some((e) => REPO_ROOTS.includes(fold(e.name)))
    // Newer rg and fd honor these names in lower case only, and a .git that is a link only when it leads somewhere,
    // so nothing else prunes; a `!`, a link to a share or a .git file under any case still counts.
    const asRead = (e: Dirent): boolean => e.name === fold(e.name) && !e.isSymbolicLink()
    const repo = item.repo || entries.some((e) => fold(e.name) === '.git' && asRead(e))
    const here: string[] = []
    // A nested repo cuts off the parent's .gitignore (not its .ignore). `.jj` only does that: it doesn't count for
    // `repo`, since an rg before 15 would not honor .gitignore because of it.
    let below: Below = item.below === null ? null : { git: isRoot ? [] : [...item.below.git], ign: [...item.below.ign] }
    if (entries.some(isLinkedIgnoreFile)) below = null
    const ignoreFiles = below === null ? [] : entries.filter((e) => e.isFile() && PRUNE_FILES.includes(fold(e.name)))
    for (const e of ignoreFiles) {
      let text: string
      try {
        text = readText(join(dir, e.name), true)
      } catch (err) {
        rethrowNetwork(err)
        continue
      }
      // A `!` in any of the four files, honored by this tool or not, stops all pruning from this folder down.
      if (text.includes('!')) {
        below = null
        here.length = 0
        break
      }
      if (!asRead(e)) continue
      const name = fold(e.name)
      if (name !== '.ignore' && !(name === '.gitignore' && honorsGitignore(repo))) continue
      const ignored = plainIgnored(text)
      here.push(...ignored.here)
      below?.[name === '.ignore' ? 'ign' : 'git'].push(...ignored.below)
    }
    for (const e of entries) {
      const name = fold(e.name)
      const full = join(dir, e.name)
      if (e.isDirectory()) {
        if (name === '.git' && infoLinksToNetwork(full)) return 'network'
        // rg and fd don't walk an ignored folder, so they never read a .git file or ignore file inside it.
        const pruned = below !== null && [here, below.git, below.ign].some((names) => names.includes(e.name))
        if (pruned) continue
        if (isAmbiguous(full)) return 'network' // rg and fd may walk into the entry without the dot instead
        stack.push({ dir: full, below, repo })
      } else if (e.isSymbolicLink()) {
        if (IGNORE_FILES.includes(name) && isNetwork(full)) return 'network'
        if (name === '.git' && (infoLinksToNetwork(full) || gitFileToNetwork(dir, bases))) return 'network'
      } else if (name === '.git' && e.isFile() && gitFileToNetwork(dir, bases)) return 'network'
    }
  }
  return 'ok'
}

/**
 * rg and fd don't follow links while walking, but they read ignore files (and .git/info/exclude) through links, in the
 * search folder and its parents up to the root. rg and fd take the parents of the real folder, Pi's find looks for a
 * .git in those of the path as given: both are checked.
 */
function ignoreFileLinksToNetwork(path: string, cwd: string): boolean {
  const starts = [...new Set([path, realish(path) ?? path])]
  return starts.some((start) => parentsLinkToNetwork(start, [...starts, resolve(cwd)]))
}

/** The check in every folder from `path` up to the root. `from`: see gitFileToNetwork's `bases`. */
function parentsLinkToNetwork(path: string, from: string[]): boolean {
  // isNetwork(path) is false here, so stat can't reach a share. Deeper folders: scanTree.
  let dir = statOf(path)?.isDirectory() === false ? dirname(path) : path
  // Every working directory rg or fd could resolve a relative gitdir or commondir against.
  const bases = [...from, dir]
  for (;;) {
    const candidates = [...IGNORE_FILES, join('.git', 'info'), join('.git', 'info', 'exclude')].map((n) => join(dir, n))
    if (candidates.some(linksToNetwork) || gitFileToNetwork(dir, bases)) return true
    const parent = dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

/** True when `path` (already absolute) is the real cwd or inside it, compared on real paths. Network, `.git` and `.pi` paths count as outside. */
export function isInside(cwd: string, path: string): boolean {
  if (isNetwork(path) || isProtectedPath(path)) return false
  const realCwd = realish(resolve(cwd))
  const real = realish(path)
  if (realCwd === undefined || real === undefined) return false
  // On macOS both are in the letter case the volume stores, so `Work` and `work` stay apart where the volume keeps both.
  const rel = isMac ? relative(realCwd, real) : relative(fold(realCwd), fold(real))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

type Decision = 'run' | 'ask' | 'block'

export function decide(level: Level, tool: string, path: string | undefined, cwd: string): Decision {
  if (level === 'full') return 'run'
  // A network path is treated like the web tools: asked below full, read-only included.
  if (READ_PATH_TOOLS.has(tool) && path !== undefined && touchesNetwork(tool, path, cwd)) return 'ask'
  if (READ_TOOLS.has(tool)) return 'run'
  if (WEB_TOOLS.has(tool)) return 'ask'
  if (level === 'read-only') return 'block'
  if (level === 'auto-edit' && EDIT_TOOLS.has(tool) && path !== undefined && isInside(cwd, path) && !protectedFile(path)) return 'run'
  return 'ask'
}

/** The approval title's argument, whole: the path, else the command, url or query, else the input as JSON. Never cut, so padding can't hide a payload. */
function summary(input: Record<string, unknown>, path: string | undefined): string {
  if (path !== undefined) return path
  const first = [input.command, input.url, input.query].find((v) => typeof v === 'string')
  return typeof first === 'string' ? first : (JSON.stringify(input) ?? '')
}

/** The two kinds of call that must not overlap: a search follows what an edit or write may be changing. */
const kindOf = (tool: string): 'edit' | 'search' | undefined =>
  EDIT_TOOLS.has(tool) ? 'edit' : tool === 'grep' || tool === 'find' ? 'search' : undefined
/** Why a call of each kind asks while one of the other kind is unfinished. */
export const UNFINISHED = {
  search: 'an edit or write approved just before it has not finished, so what it searches can still change',
  edit: 'a search approved just before it has not finished, and could follow what this changes'
}

const isLevel = (s: unknown): s is Level => (LEVELS as readonly unknown[]).includes(s)

/**
 * Where the level that was set is kept: on globalThis, for as long as this Pi process lives. Pi loads its extensions
 * again in the same process on a fork, clone, reload or new session, and gives no sign of a reload; a level kept in the
 * extension would silently be the start level again.
 */
export const LEVEL_KEY = Symbol.for('opm-desktop.permission-level')
const kept = globalThis as { [LEVEL_KEY]?: unknown }

/**
 * Tells the app the folder this conversation runs in, the one every check here uses, apart from any question, so that
 * nothing in a command or a path can pass for it. Pi says it nowhere else. Main reads both keys (pi-process.ts) and
 * shows neither as a status.
 */
function tellFolder(key: 'opm-folder' | 'opm-approval', ctx: ExtensionContext): void {
  if (ctx.mode === 'rpc') ctx.ui.setStatus(key, JSON.stringify({ cwd: ctx.cwd, file: ctx.sessionManager.getSessionFile() }))
}

export default function opmPermissions(pi: ExtensionAPI): void {
  // A subagent's child starts at read-only through this env; anything else starts at ask.
  const start = process.env.OPM_PERMISSION_LEVEL
  const level = (): Level => {
    const set = kept[LEVEL_KEY]
    return isLevel(set) ? set : isLevel(start) ? start : 'ask'
  }
  const allowed = new Set<string>() // "Allow <tool> for this session": until this Pi process ends
  // Tree scans by search folder; dropped when any tool but read, grep, find, ls runs (it could change the tree), or after 5 minutes.
  const scans = new Map<string, { at: number; result: TreeScan }>()
  const scan = (tool: 'grep' | 'find', path: string, cwd: string, prune: boolean): TreeScan => {
    // The real folder, in the letter case the volume stores (rg and fd read that one's parents), and on macOS the
    // shares mounted at the time.
    const top = realish(path) ?? path
    const key = [tool, prune, resolve(cwd), fold(path) === fold(top) ? '' : path, top, isMac ? networkMounts() : ''].join('\0')
    const hit = scans.get(key)
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.result
    let result: TreeScan
    try {
      result = scanTree(top, [top, path, resolve(cwd)], tool, prune)
    } catch (e) {
      if (!(e instanceof NetworkPathError)) throw e
      result = 'network'
    }
    scans.set(key, { at: Date.now(), result })
    return result
  }
  // Every tool but these can change the tree, edit and write included: through a link, a gitdir or a commondir the scan
  // may have followed any file.
  // Checked on the call and again when the tool finishes: Pi runs every call hook of a batch before any tool.
  const dropScans = (tool: string): void => {
    if (READ_PATH_TOOLS.has(tool)) return
    scans.clear()
    forgetMounts()
  }
  // Edits and searches approved but not finished. Pi asks for approval of every call in a step before it
  // runs any, so the checks of one can be out of date once the other has run. An aborted call, or one that another
  // extension blocks, has no tool_result, only tool_execution_end; the end of the run clears whatever is left.
  const unfinished = new Set<{ id: string; kind: 'edit' | 'search' }>()
  // Ids can repeat within a step (Pi stores '' when a server sends none), and then an end doesn't say whose it is. What
  // such an id stands for counts until turn_end, which Pi sends when every call of the step has ended, aborted or not.
  const started = new Set<string>()
  const repeated = new Set<string>()
  /** A call with this id has ended. */
  const finish = (id: string): void => {
    if (id === '' || repeated.has(id)) return
    for (const entry of unfinished) if (entry.id === id) unfinished.delete(entry)
  }
  // At the start, and whenever Pi goes on in another conversation, before any call there.
  pi.on('session_start', (_event, ctx) => tellFolder('opm-folder', ctx))
  // Comes before the approval of every call, and before the end of one that never gets there (an unknown tool).
  pi.on('tool_execution_start', ({ toolCallId: id }) => {
    if (started.has(id)) repeated.add(id)
    started.add(id)
  })
  pi.on('tool_result', (event: ToolResultEvent): undefined => {
    finish(event.toolCallId)
    dropScans(event.toolName)
    return undefined
  })
  pi.on('tool_execution_end', (event) => finish(event.toolCallId))
  pi.on('turn_end', () => {
    started.clear()
    for (const entry of unfinished) {
      if (entry.id === '' || repeated.has(entry.id)) unfinished.delete(entry)
      else started.add(entry.id) // still running, for a tool that didn't wait for it
    }
    repeated.clear()
  })
  pi.on('agent_end', () => {
    for (const set of [unfinished, started, repeated]) set.clear()
  })

  // `permissions` is for the owner to type; the app sends `opm-permissions`, which keeps working when another
  // extension also registers `permissions` (Pi then suffixes both).
  const permissionsCommand: Parameters<ExtensionAPI['registerCommand']>[1] = {
    description: `Set the permission level: ${LEVELS.join(', ')}`,
    handler: async (args, ctx) => {
      const next = args.trim()
      if (isLevel(next)) kept[LEVEL_KEY] = next
      else ctx.ui.notify(`Unknown permission level "${next}". Use one of: ${LEVELS.join(', ')}.`, 'error')
    }
  }
  pi.registerCommand('permissions', permissionsCommand)
  pi.registerCommand('opm-permissions', permissionsCommand)

  pi.on('tool_call', async (event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> => {
    const tool = event.toolName
    const input: Record<string, unknown> = event.input
    dropScans(tool)
    let path: string | undefined
    if (EDIT_TOOLS.has(tool) && typeof input.path === 'string') path = resolveToolPath(input.path, ctx.cwd)
    // grep, find and ls search cwd when `path` is absent or empty, as Pi's tools do.
    else if (READ_PATH_TOOLS.has(tool)) path = resolveToolPath(typeof input.path === 'string' && input.path ? input.path : '.', ctx.cwd)
    const kind = kindOf(tool)
    const overlaps = (): boolean => level() !== 'full' && kind !== undefined && [...unfinished].some((u) => u.kind !== kind)
    const approve = (): undefined => {
      if (kind !== undefined) unfinished.add({ id: event.toolCallId, kind })
      return undefined
    }
    let decision = decide(level(), tool, path, ctx.cwd)
    const overlap = overlaps()
    if (overlap && decision === 'run') decision = 'ask'
    // Below full, a grep/find that passed the path checks still asks when its tree holds a way to a share.
    // rg's --glob overrides ignore files, so a grep with a glob prunes nothing.
    const prune = !(tool === 'grep' && typeof input.glob === 'string' && input.glob !== '')
    const tree =
      decision === 'run' && level() !== 'full' && (tool === 'grep' || tool === 'find') && path !== undefined
        ? scan(tool, path, ctx.cwd, prune)
        : 'ok'
    if (tree !== 'ok') decision = 'ask'
    if (decision === 'run') return approve()
    if (decision === 'block') {
      return { block: true, reason: `The ${tool} call was blocked: the permission level is read-only.` }
    }
    const secret = EDIT_TOOLS.has(tool) && path !== undefined ? protectedFile(path) : undefined
    const reasons = [
      tree === 'too-large' ? TOO_LARGE : undefined,
      secret !== undefined ? `protected file: ${secret}` : undefined,
      overlap && kind !== undefined ? UNFINISHED[kind] : undefined
    ].filter((r) => r !== undefined)
    const why = reasons.length > 0 ? ` (${reasons.join('; ')})` : ''
    if (!ctx.hasUI) {
      return { block: true, reason: `The ${tool} call was blocked: it needs the user's approval, and this Pi has no way to ask${why}.` }
    }
    // "Allow <tool> for this session" never covers network, .git or .pi paths: those ask every time.
    // Nor protected files (.env, keys, lockfiles), nor a search and an edit at the same time.
    const special =
      overlap ||
      tree !== 'ok' ||
      secret !== undefined ||
      (path !== undefined &&
        (READ_PATH_TOOLS.has(tool) ? touchesNetwork(tool, path, ctx.cwd) : isNetwork(path) || isProtectedPath(path)))
    if (allowed.has(tool) && !special) return approve()
    const forSession = allowForSession(tool)
    const ask = async (reason: string): Promise<boolean> => {
      tellFolder('opm-approval', ctx) // right before the question, with nothing in between
      const choice = await ctx.ui.select(`Allow ${tool}: ${summary(input, path)}${reason}`, [ALLOW_ONCE, forSession, DENY])
      if (choice === forSession) allowed.add(tool)
      return choice === ALLOW_ONCE || choice === forSession
    }
    // Calls that another tool makes can be approved while this question is open. Then it is asked once more, with the reason.
    if ((await ask(why)) && (overlap || kind === undefined || !overlaps() || (await ask(` (${UNFINISHED[kind]})`)))) return approve()
    return { block: true, reason: `The user denied this ${tool} call.` }
  })
}
