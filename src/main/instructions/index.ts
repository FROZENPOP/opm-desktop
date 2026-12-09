// The owner's global instructions for Pi: the context file in Pi's agent folder, read in every working directory.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { MAX_INSTRUCTIONS_BYTES } from '../../shared/ipc'
import { agentDir } from '../env'

/** Pi's own order (resource-loader's loadContextFileFromDir); the upper-case .MD names matter only where case does. */
const CANDIDATES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']

const isFile = (p: string): Promise<boolean> => stat(p).then((s) => s.isFile(), () => false)

/** The file Pi reads: the first candidate that exists as a file, else AGENTS.md (not created until a save). */
export async function instructionsPath(dir = agentDir()): Promise<string> {
  for (const name of CANDIDATES) if (await isFile(join(dir, name))) return join(dir, name)
  return join(dir, 'AGENTS.md')
}

const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

export async function getInstructions(dir = agentDir()): Promise<{ path: string; text: string }> {
  const path = await instructionsPath(dir)
  try {
    return { path, text: stripBom(await readFile(path, 'utf8')) }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { path, text: '' }
    throw new Error(`Couldn't read ${path}: ${(e as Error).message}`, { cause: e })
  }
}

const tooBig = (what: string): Error => new Error(`${what} is over 256 KB. Pi's instructions must be 256 KB or less.`)

let queue: Promise<unknown> = Promise.resolve()

/**
 * Writes the text atomically (a temp file beside it, then rename). Empty text with no file yet creates nothing.
 * Saves run one at a time, in the order they were asked for, so an older text never lands after a newer one.
 */
export function setInstructions(text: unknown, dir = agentDir()): Promise<void> {
  if (typeof text !== 'string') return Promise.reject(new Error('The instructions must be text.'))
  if (Buffer.byteLength(text, 'utf8') > MAX_INSTRUCTIONS_BYTES) return Promise.reject(tooBig('The text'))
  const save = async (): Promise<void> => {
    const path = await instructionsPath(dir)
    const exists = await isFile(path)
    if (!exists && text === '') return
    // A linked file (dotfiles) stays a link: write beside its target.
    const target = exists ? await realpath(path) : path
    await mkdir(dirname(target), { recursive: true })
    const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
    try {
      await writeFile(temp, text, 'utf8')
      await rename(temp, target)
    } catch (e) {
      await rm(temp, { force: true }).catch(() => {})
      throw new Error(`Couldn't save ${path}: ${(e as Error).message}`, { cause: e })
    }
  }
  const run = queue.then(save, save)
  queue = run.catch(() => {})
  return run
}

/** A picked .md/.txt file's text: at most 256 KB of valid UTF-8. */
export async function readInstructionsFile(path: string): Promise<string> {
  const name = basename(path)
  if ((await stat(path)).size > MAX_INSTRUCTIONS_BYTES) throw tooBig(name)
  const bytes = await readFile(path)
  try {
    return stripBom(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error(`${name} isn't UTF-8 text.`)
  }
}
