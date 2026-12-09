// opm-undo: saves each file before the run's first edit/write of it, and `/opm-undo` puts the last run's files back.
// Contract in ARCHITECTURE.md ("v4 (add-ons)", "Undo the last run").
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

export const MESSAGE_TYPE = 'opm-undo'
export const NOT_COVERED = 'Changes made by bash or powershell are not covered.'

/** The path the way Pi's edit/write tools resolve it (resolveToCwd in Pi's tools/path-utils.js), then absolute. */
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
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p)
}

const ABSENT = 'absent'

/** The file's bytes, or undefined when it doesn't exist. */
async function bytesOf(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}
const hashOf = (bytes: Buffer | undefined): string => (bytes ? createHash('sha256').update(bytes).digest('hex') : ABSENT)

interface Saved {
  /** Where the bytes before the run are kept; undefined when the file didn't exist. */
  copy?: string
  before: string
  /** Hash of what the run left, set on tool_result. */
  after?: string
}
interface Checkpoint {
  dir: string
  files: Map<string, Saved>
  /** Set when an undo of this checkpoint finished. */
  undone?: boolean
}

/** Moves a file, copying when it has to cross drives. */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    await copyFile(from, to)
    await unlink(from)
  }
}

/** True while a process with this pid exists (EPERM: it exists but belongs to someone else). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Removes the checkpoint folders (`<base>/<pid>`) of Pi processes that are gone (a crash or a kill skips
 * session_shutdown). Folders that aren't a bare pid, such as `removed-*`, are never touched.
 */
export async function sweep(base: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(base)
  } catch {
    return // no folder yet: nothing to sweep
  }
  for (const name of names) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid || alive(Number(name))) continue
    await rm(join(base, name), { recursive: true, force: true })
  }
}

export default function opmUndo(pi: ExtensionAPI): void {
  const base = join(tmpdir(), 'opm-undo')
  const root = join(base, String(process.pid))
  let copies = 0
  // ponytail: best effort; a folder still locked by another program is swept on a later start.
  void sweep(base).catch(() => undefined)
  /** The latest run that changed a file. */
  let checkpoint: Checkpoint | undefined
  /** The current run's saves, until its first edit/write succeeds; then it replaces `checkpoint`. */
  let current: Checkpoint | undefined

  pi.on('agent_settled', async () => {
    const done = current
    current = undefined
    if (done && done !== checkpoint) await rm(done.dir, { recursive: true, force: true })
  })

  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName !== 'edit' && event.toolName !== 'write') return
    const input: unknown = event.input
    const raw = typeof input === 'object' && input !== null && 'path' in input ? input.path : undefined
    if (typeof raw !== 'string') return
    const path = resolveToolPath(raw, ctx.cwd)
    // A folder of its own per run, so a reloaded copy of this extension in the same Pi never shares one.
    if (!current) {
      await mkdir(root, { recursive: true })
      current = { dir: await mkdtemp(join(root, 'run-')), files: new Map() }
    }
    if (current.files.has(path)) return
    const bytes = await bytesOf(path)
    const saved: Saved = { before: hashOf(bytes) }
    if (bytes) {
      // Written under a temporary name and renamed when complete, and only then recorded: a failed copy (disk
      // full) throws, Pi blocks the edit, and the next edit of this path tries the copy again.
      const copy = join(current.dir, String(++copies))
      const part = `${copy}.part`
      try {
        await writeFile(part, bytes)
        await rename(part, copy)
      } catch (e) {
        await rm(part, { force: true })
        throw new Error(`opm-undo could not save a copy of ${raw} before changing it, so the change was stopped: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
      }
      saved.copy = copy
    }
    if (!current.files.has(path)) current.files.set(path, saved)
  })

  pi.on('tool_result', async (event, ctx) => {
    if (!current || (event.toolName !== 'edit' && event.toolName !== 'write')) return
    const input: unknown = event.input
    const raw = typeof input === 'object' && input !== null && 'path' in input ? input.path : undefined
    if (typeof raw !== 'string') return
    const path = resolveToolPath(raw, ctx.cwd)
    const saved = current.files.get(path)
    if (!saved) return
    saved.after = hashOf(await bytesOf(path))
    if (!event.isError && checkpoint !== current) {
      const old = checkpoint
      checkpoint = current
      if (old) await rm(old.dir, { recursive: true, force: true })
    }
  })

  pi.on('session_shutdown', async () => {
    await rm(root, { recursive: true, force: true })
  })

  // `undo` is for the owner to type; the app sends `opm-undo`, which keeps working when another extension also
  // registers `undo` (Pi then suffixes both).
  const undoCommand: Parameters<ExtensionAPI['registerCommand']>[1] = {
    description: "Put back the files the last run changed with edit or write",
    handler: async (_args, ctx) => {
      if (!ctx.isIdle()) {
        ctx.ui.notify("Can't undo while a run is going. Stop it or wait for it to finish.", 'warning')
        return
      }
      const cp = checkpoint
      const files = cp ? [...cp.files].filter(([, s]) => s.after !== undefined && s.after !== s.before) : []
      if (!cp || files.length === 0) {
        ctx.ui.notify('Nothing to undo: the last run made no edit or write.', 'info')
        return
      }
      const show = (p: string): string => display(p, ctx)
      const ok = await ctx.ui.confirm(
        'Undo the last run?',
        `This puts back ${files.length === 1 ? '1 file' : `${files.length} files`}:\n${files.map(([p]) => `- ${show(p)}`).join('\n')}\n\n${NOT_COVERED}`
      )
      if (!ok) return
      // Another card already undid this run, and no run has made a newer checkpoint since.
      if (cp.undone && !checkpoint) {
        ctx.ui.notify('Nothing left to undo: the last run was already undone.', 'info')
        return
      }
      // The card may have waited while another run changed files: that run's checkpoint is not this one.
      if (checkpoint !== cp || !ctx.isIdle()) {
        ctx.ui.notify('Nothing was undone: another run changed files while this was being asked. Undo again to put that run back.', 'warning')
        return
      }

      const restored: string[] = []
      const removed: string[] = []
      const skipped: string[] = []
      const failed: string[] = []
      const removedDir = join(base, `removed-${process.pid}-${Date.now()}`)
      for (const [path, saved] of files) {
        try {
          if (hashOf(await bytesOf(path)) !== saved.after) {
            skipped.push(show(path))
          } else if (saved.copy) {
            await writeFile(path, await readFile(saved.copy))
            restored.push(show(path))
          } else {
            // Kept at its path relative to cwd (outside cwd: its absolute path without the drive colon), so two
            // created files with the same name never collide.
            const to = join(removedDir, show(path).replace(/^([a-z]):/i, '$1').replace(/^[\\/]+/, ''))
            await mkdir(dirname(to), { recursive: true })
            await move(path, to)
            removed.push(show(path))
          }
        } catch (e) {
          failed.push(`${show(path)} (${e instanceof Error ? e.message : String(e)})`)
        }
      }
      if (checkpoint === cp) checkpoint = undefined
      cp.undone = true
      await rm(cp.dir, { recursive: true, force: true })

      const lines = ['The user undid the last run. Files are now as they were before it:']
      if (restored.length) lines.push(`Restored: ${restored.join(', ')}`)
      if (removed.length) lines.push(`Removed (created by the run, moved to ${removedDir}): ${removed.join(', ')}`)
      if (skipped.length) lines.push(`Skipped (changed since the run, left as they are): ${skipped.join(', ')}`)
      if (failed.length) lines.push(`Could not put back: ${failed.join(', ')}`)
      lines.push(NOT_COVERED)
      const text = lines.join('\n')
      // Idle and without triggerTurn, Pi appends this to the session at once without starting a run; it is a
      // custom message, so the model sees it in context on its next turn.
      pi.sendMessage({ customType: MESSAGE_TYPE, content: text, display: true })
      ctx.ui.notify(text.replace(/^.*\n/, 'Undo: '), skipped.length || failed.length ? 'warning' : 'info')
    }
  }
  pi.registerCommand('undo', undoCommand)
  pi.registerCommand('opm-undo', undoCommand)
}

/** Relative to cwd when inside it, with forward slashes; otherwise the absolute path. */
function display(path: string, ctx: ExtensionContext): string {
  const rel = relative(ctx.cwd, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.replaceAll('\\', '/') : path
}
