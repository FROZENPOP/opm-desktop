import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAX_BYTES, readFile } from '.'

let base: string
let cwd: string
let outside: string

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'opm-files-'))
  cwd = join(base, 'project')
  outside = join(base, 'secret')
  await mkdir(join(cwd, 'src'), { recursive: true })
  await mkdir(outside)
  await writeFile(join(cwd, 'src', 'a.ts'), 'const a = 1\n')
  await writeFile(join(cwd, '..notes.txt'), 'dots in the name\n')
  await writeFile(join(outside, 'key.txt'), 'secret\n')
  await writeFile(join(cwd, 'big.txt'), Buffer.alloc(MAX_BYTES + 1, 'a'))
  await writeFile(join(cwd, 'bin.dat'), Buffer.from([0x50, 0x4b, 0x00, 0x03]))
  await symlink(outside, join(cwd, 'junction-out'), 'junction')
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

const isError = (r: { text: string } | { error: string }): boolean => 'error' in r && r.error.length > 0

describe('readFile', () => {
  it('returns the text of a file inside cwd, relative or absolute', async () => {
    expect(await readFile(cwd, 'src/a.ts')).toEqual({ text: 'const a = 1\n' })
    expect(await readFile(cwd, join(cwd, 'src', 'a.ts'))).toEqual({ text: 'const a = 1\n' })
    expect(await readFile(cwd, '..notes.txt')).toEqual({ text: 'dots in the name\n' })
  })

  it('refuses paths that leave cwd', async () => {
    expect(isError(await readFile(cwd, '../secret/key.txt'))).toBe(true)
    expect(isError(await readFile(cwd, 'src/../../secret/key.txt'))).toBe(true)
    expect(isError(await readFile(cwd, join(outside, 'key.txt')))).toBe(true)
    const other = parse(cwd).root.toUpperCase().startsWith('Z') ? 'Y:\\x.txt' : 'Z:\\x.txt'
    expect(isError(await readFile(cwd, other))).toBe(true)
  })

  it('refuses a junction or symlink that points outside cwd', async () => {
    expect(await readFile(cwd, 'junction-out/key.txt')).toMatchObject({ error: expect.stringContaining('outside') })
    let fileLink = true
    try {
      await symlink(join(outside, 'key.txt'), join(cwd, 'link.txt'), 'file')
    } catch {
      fileLink = false // file symlinks need Developer Mode or admin on Windows
    }
    if (fileLink) expect(await readFile(cwd, 'link.txt')).toMatchObject({ error: expect.stringContaining('outside') })
  })

  it('explains missing files, folders, large and binary files', async () => {
    expect(await readFile(cwd, 'nope.ts')).toMatchObject({ error: expect.stringContaining('does not exist') })
    expect(await readFile(cwd, 'src')).toMatchObject({ error: expect.stringContaining('folder') })
    expect(await readFile(cwd, 'big.txt')).toMatchObject({ error: expect.stringContaining('too large') })
    expect(await readFile(cwd, 'bin.dat')).toMatchObject({ error: expect.stringContaining('binary') })
  })

  it('never throws', async () => {
    expect(isError(await readFile(join(base, 'no-such-cwd'), 'a.ts'))).toBe(true)
    expect(isError(await readFile(cwd, ''))).toBe(true)
    expect(isError(await readFile(cwd, 'a\0b'))).toBe(true)
    expect(isError(await readFile(cwd, 42 as unknown as string))).toBe(true)
  })
})
