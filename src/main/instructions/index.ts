// The owner's global instructions for Pi: the context file in Pi's agent folder, read in every working directory.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { MAX_INSTRUCTIONS_BYTES } from '../../shared/ipc'
import { agentDir } from '../env'

/** Pi's own order (resource-loader's loadContextFileFromDir); the upper-case .MD names matter only where case does. */
const CANDIDATES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']

const BOM = String.fromCharCode(0xfeff)

const isFile = (p: string): Promise<boolean> => stat(p).then((s) => s.isFile(), () => false)

/** The file Pi reads: the first candidate that exists as a file, else AGENTS.md (not created until a save). */
export async function instructionsPath(dir = agentDir()): Promise<string> {
  for (const name of CANDIDATES) if (await isFile(join(dir, name))) return join(dir, name)
  return join(dir, 'AGENTS.md')
}

/** A file's text as the text box holds it (LF line breaks, no BOM), plus how to write it back as it was. */
interface Decoded {
  text: string
  crlf: boolean
  bom: boolean
}

/** Strict UTF-8: any other encoding throws instead of turning into U+FFFD, which a save would then write over. */
function decode(bytes: Uint8Array, what: string): Decoded {
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error(`${what} isn't UTF-8 text, so OPM Desktop won't edit it. Save it as UTF-8 first.`)
  }
  const bom = raw.startsWith(BOM)
  const body = bom ? raw.slice(1) : raw
  // The first line break decides; a file without one (or a new file) is LF.
  return { text: body.replace(/\r\n/g, '\n'), crlf: /^[^\n]*\r\n/.test(body), bom }
}

/** The file's text, or undefined when it doesn't exist. Rejects readably, including for a file that isn't UTF-8. */
async function readDecoded(path: string): Promise<Decoded | undefined> {
  let bytes: Buffer
  try {
    bytes = await readFile(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`Couldn't read ${path}: ${(e as Error).message}`, { cause: e })
  }
  return decode(bytes, path)
}

const tooBig = (what: string): Error => new Error(`${what} is over 256 KB. Pi's instructions must be 256 KB or less.`)

let queue: Promise<unknown> = Promise.resolve()

/** Waits for any save still running, so reopening Settings right after a save-on-close shows the saved text. */
export async function getInstructions(dir = agentDir()): Promise<{ path: string; text: string }> {
  await queue
  const path = await instructionsPath(dir)
  return { path, text: (await readDecoded(path))?.text ?? '' }
}

/**
 * Writes the text atomically (a temp file beside it, then rename), keeping the file's line endings and BOM. Empty text
 * with no file yet creates nothing; a file that isn't UTF-8 is never written over. Saves run one at a time, in the
 * order they were asked for, so an older text never lands after a newer one.
 */
export function setInstructions(text: unknown, dir = agentDir()): Promise<void> {
  if (typeof text !== 'string') return Promise.reject(new Error('The instructions must be text.'))
  if (Buffer.byteLength(text, 'utf8') > MAX_INSTRUCTIONS_BYTES) return Promise.reject(tooBig('The text'))
  const save = async (): Promise<void> => {
    const path = await instructionsPath(dir)
    // Read at save time, so the line endings are the file's as it is now.
    const old = (await isFile(path)) ? await readDecoded(path) : undefined
    if (!old && text === '') return
    const lf = text.replace(/\r\n/g, '\n')
    const out = (old?.bom ? BOM : '') + (old?.crlf ? lf.replace(/\n/g, '\r\n') : lf)
    // A linked file (dotfiles) stays a link: write beside its target.
    const target = old ? await realpath(path) : path
    await mkdir(dirname(target), { recursive: true })
    const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`)
    try {
      await writeFile(temp, out, 'utf8')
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

/** A picked .md/.txt file's text (at most 256 KB of UTF-8), as the text box holds it: LF line breaks, no BOM. */
export async function readInstructionsFile(path: string): Promise<string> {
  const name = basename(path)
  if ((await stat(path)).size > MAX_INSTRUCTIONS_BYTES) throw tooBig(name)
  return decode(await readFile(path), name).text
}
