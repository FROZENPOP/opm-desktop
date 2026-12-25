// Which sessions are put away (ARCHITECTURE.md v14): a list in <userData>/opm-archive.json. Pi's own files are never
// touched for it.
import { readFile } from 'node:fs/promises'
import { writeAtomic } from '../atomic'
import { fileKey } from './file-key'

export interface ArchiveDeps {
  /** <userData>/opm-archive.json, asked for at the first use. */
  file(): string
  readFile?(path: string): Promise<string>
  /** Replaces the file atomically. */
  writeFile?(path: string, data: string): Promise<void>
  /** One spelling per file (fileKey). */
  keyOf?(file: string): string
}

export interface Archive {
  /** The archived files, by fileKey. Empty while the archive file can't be read: the sessions list must never wait for it. */
  all(): Promise<Map<string, string>>
  has(file: string): Promise<boolean>
  /** Marks or unmarks these files in one write. False when nothing changed. Rejects, and changes nothing, when the
   * archive file can't be read or written. */
  change(marks: { file: string; archived: boolean }[]): Promise<boolean>
}

const why = (e: unknown): string => (e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.message) : String(e))

export function createArchive(deps: ArchiveDeps): Archive {
  const read = deps.readFile ?? ((p) => readFile(p, 'utf8'))
  const write = deps.writeFile ?? writeAtomic
  const keyOf = deps.keyOf ?? fileKey
  /** What the file holds; undefined until it could be read once. */
  let known: Map<string, string> | undefined

  const load = async (): Promise<Map<string, string>> => {
    if (known) return known
    let text: string
    try {
      text = await read(deps.file())
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return (known = new Map())
      throw new Error(`The list of archived sessions couldn't be read (${why(e)}).`, { cause: e })
    }
    let files: unknown
    try {
      files = (JSON.parse(text) as { files?: unknown } | null)?.files
    } catch {
      files = undefined
    }
    if (!Array.isArray(files) || !files.every((f): f is string => typeof f === 'string')) {
      throw new Error('The list of archived sessions (opm-archive.json) is damaged, so nothing in it was changed.')
    }
    return (known = new Map(files.map((f) => [keyOf(f), f])))
  }

  // One after another, each on top of the one before, so two changes at once lose neither.
  let last: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = last.then(fn)
    last = run.catch(() => {})
    return run
  }

  const all = (): Promise<Map<string, string>> => inTurn(async () => new Map(await load().catch(() => new Map<string, string>())))
  return {
    all,
    has: async (file) => (await all()).has(keyOf(file)),
    change: (marks) =>
      inTurn(async () => {
        const next = new Map(await load())
        let changed = false
        for (const { file, archived } of marks) {
          const key = keyOf(file)
          if (next.has(key) === archived) continue
          changed = true
          if (archived) next.set(key, file)
          else next.delete(key)
        }
        if (!changed) return false
        try {
          await write(deps.file(), JSON.stringify({ files: [...next.values()] }, null, 2))
        } catch (e) {
          throw new Error(`The list of archived sessions couldn't be saved (${why(e)}).`, { cause: e })
        }
        known = next
        return true
      })
  }
}
