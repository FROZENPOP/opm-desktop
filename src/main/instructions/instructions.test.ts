import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Pi's own resolver (types-only devDependency at runtime; tests may load it) decides which file Pi reads.
import { loadProjectContextFiles } from '@earendil-works/pi-coding-agent'
import { getInstructions, instructionsPath, readInstructionsFile, setInstructions } from '.'

vi.mock('node:fs/promises', { spy: true })

let dir: string
const cwd = (): string => mkdtempSync(join(dir, 'cwd-'))
/** What Pi itself loads as the global context file from `dir`. */
const piReads = (): { path: string; content: string } | undefined =>
  loadProjectContextFiles({ cwd: cwd(), agentDir: dir }).find((f) => f.path.startsWith(dir + '\\') || f.path.startsWith(dir + '/'))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'opm-instructions-'))
})
afterEach(() => {
  vi.mocked(fsp.rename).mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

describe('which file', () => {
  it('none: AGENTS.md in the agent folder, empty text, nothing created', async () => {
    expect(await getInstructions(dir)).toEqual({ path: join(dir, 'AGENTS.md'), text: '' })
    await setInstructions('', dir)
    expect(readdirSync(dir)).toEqual([])
  })

  it('an existing CLAUDE.md is edited in place, not shadowed by a new AGENTS.md', async () => {
    writeFileSync(join(dir, 'CLAUDE.md'), 'old')
    expect(await getInstructions(dir)).toEqual({ path: join(dir, 'CLAUDE.md'), text: 'old' })
    await setInstructions('new', dir)
    expect(readdirSync(dir)).toEqual(['CLAUDE.md'])
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe('new')
    expect(piReads()).toEqual({ path: join(dir, 'CLAUDE.md'), content: 'new' })
  })

  it('follows Pi: AGENTS.override.md, then AGENTS.md, then CLAUDE.md', async () => {
    writeFileSync(join(dir, 'CLAUDE.md'), 'c')
    writeFileSync(join(dir, 'AGENTS.md'), 'a')
    expect(await instructionsPath(dir)).toBe(join(dir, 'AGENTS.md'))
    expect(piReads()?.path).toBe(join(dir, 'AGENTS.md'))
    writeFileSync(join(dir, 'AGENTS.override.md'), 'o')
    expect(await getInstructions(dir)).toEqual({ path: join(dir, 'AGENTS.override.md'), text: 'o' })
    expect(piReads()?.path).toBe(join(dir, 'AGENTS.override.md'))
  })

  it('a folder named AGENTS.md is skipped, as Pi skips it', async () => {
    mkdirSync(join(dir, 'AGENTS.md'))
    writeFileSync(join(dir, 'CLAUDE.md'), 'c')
    expect(await instructionsPath(dir)).toBe(join(dir, 'CLAUDE.md'))
  })

  it.runIf(process.platform === 'win32')('case-insensitive on Windows: claude.md counts', async () => {
    writeFileSync(join(dir, 'claude.md'), 'c')
    expect((await getInstructions(dir)).text).toBe('c')
    await setInstructions('d', dir)
    expect(readdirSync(dir)).toEqual(['claude.md'])
    expect(piReads()?.content).toBe('d')
  })
})

describe('saving', () => {
  it('writes exactly the text where Pi reads it, through a temp file and rename', async () => {
    const text = 'Use tabs.\n\n- Ünïcode ✓\nend'
    await setInstructions(text, dir)
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe(text)
    expect(readdirSync(dir)).toEqual(['AGENTS.md']) // no temp left behind
    const [from, to] = vi.mocked(fsp.rename).mock.calls[0]
    expect(to).toBe(join(dir, 'AGENTS.md'))
    expect(String(from)).toMatch(/[\\/]\.AGENTS\.md\.[0-9a-f-]+\.tmp$/)
    expect(piReads()).toEqual({ path: join(dir, 'AGENTS.md'), content: text })
  })

  it('a failed rename leaves the old file whole, removes the temp and rejects readably', async () => {
    writeFileSync(join(dir, 'AGENTS.md'), 'old')
    vi.mocked(fsp.rename).mockRejectedValueOnce(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }))
    await expect(setInstructions('new', dir)).rejects.toThrow(`Couldn't save ${join(dir, 'AGENTS.md')}: EPERM`)
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('old')
    expect(readdirSync(dir)).toEqual(['AGENTS.md'])
  })

  it('creates the agent folder when it does not exist yet', async () => {
    const sub = join(dir, 'agent')
    await setInstructions('x', sub)
    expect(readFileSync(join(sub, 'AGENTS.md'), 'utf8')).toBe('x')
  })

  it('emptying an existing file keeps it, empty', async () => {
    writeFileSync(join(dir, 'AGENTS.md'), 'old')
    await setInstructions('', dir)
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('')
  })

  it('rejects a non-string and more than 256 KB, writing nothing', async () => {
    await expect(setInstructions(42, dir)).rejects.toThrow('The instructions must be text.')
    await expect(setInstructions('x'.repeat(256 * 1024 + 1), dir)).rejects.toThrow('over 256 KB')
    await setInstructions('x'.repeat(256 * 1024), dir) // exactly 256 KB is fine
    // 256 KB counts bytes, not characters: 87,382 three-byte characters are over.
    await expect(setInstructions('✓'.repeat(87_382), dir)).rejects.toThrow('over 256 KB')
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toHaveLength(256 * 1024)
  })

  it('saves land in the order they were asked for', async () => {
    const all = ['a', 'b', 'c', 'd'].map((t) => setInstructions(t.repeat(100_000), dir))
    await Promise.all(all)
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('d'.repeat(100_000))
  })

  it('getInstructions waits for a save still running, so reopening Settings shows the saved text', async () => {
    writeFileSync(join(dir, 'AGENTS.md'), 'old')
    const real = (await vi.importActual<typeof fsp>('node:fs/promises')).rename
    vi.mocked(fsp.rename).mockImplementationOnce(async (a, b) => {
      await new Promise((r) => setTimeout(r, 100)) // a slow disk
      return real(a, b)
    })
    const saving = setInstructions('new', dir) // the flush on close, not awaited
    expect((await getInstructions(dir)).text).toBe('new')
    await saving
  })
})

describe('encodings and line endings', () => {
  const file = (): string => join(dir, 'CLAUDE.md')

  it('a file that is not UTF-8 (Windows-1252 "café") is a read error and is never written over', async () => {
    const cp1252 = Buffer.from([0x63, 0x61, 0x66, 0xe9]) // café
    writeFileSync(file(), cp1252)
    await expect(getInstructions(dir)).rejects.toThrow(`${file()} isn't UTF-8 text, so OPM Desktop won't edit it.`)
    await expect(setInstructions('café, edited', dir)).rejects.toThrow("isn't UTF-8 text") // even if the renderer tries
    expect(readFileSync(file())).toEqual(cp1252)
    expect(readdirSync(dir)).toEqual(['CLAUDE.md'])
  })

  it('a CRLF file reads as LF and is written back with CRLF; an LF file and a new file stay LF', async () => {
    writeFileSync(file(), 'one\r\ntwo\r\n')
    expect((await getInstructions(dir)).text).toBe('one\ntwo\n')
    await setInstructions('one\ntwo\nthree\n', dir)
    expect(readFileSync(file(), 'utf8')).toBe('one\r\ntwo\r\nthree\r\n')
    expect(piReads()?.content).toBe('one\r\ntwo\r\nthree\r\n')

    writeFileSync(file(), 'one\ntwo\n')
    await setInstructions('a\nb', dir)
    expect(readFileSync(file(), 'utf8')).toBe('a\nb')

    rmSync(file())
    await setInstructions('a\nb', dir)
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toBe('a\nb')
  })

  it('a BOM is kept on write and not shown in the text', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf])
    writeFileSync(file(), Buffer.concat([bom, Buffer.from('hi')]))
    expect((await getInstructions(dir)).text).toBe('hi')
    await setInstructions('bye', dir)
    expect(readFileSync(file())).toEqual(Buffer.concat([bom, Buffer.from('bye')]))
  })
})

describe('load from file', () => {
  it('returns the text of a .md file, without a BOM', async () => {
    const f = join(dir, 'mine.md')
    writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello ✓')]))
    expect(await readInstructionsFile(f)).toBe('hello ✓')
    writeFileSync(f, 'a\r\nb\r\n')
    expect(await readInstructionsFile(f)).toBe('a\nb\n') // as the text box holds it
  })

  it('refuses a file over 256 KB or not UTF-8, readably', async () => {
    const big = join(dir, 'big.md')
    writeFileSync(big, 'x'.repeat(256 * 1024 + 1))
    await expect(readInstructionsFile(big)).rejects.toThrow("big.md is over 256 KB. Pi's instructions must be 256 KB or less.")
    const bin = join(dir, 'bin.txt')
    writeFileSync(bin, Buffer.from([0xff, 0xfe, 0x00, 0x81]))
    await expect(readInstructionsFile(bin)).rejects.toThrow("bin.txt isn't UTF-8 text, so OPM Desktop won't edit it.")
    expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false)
  })
})
