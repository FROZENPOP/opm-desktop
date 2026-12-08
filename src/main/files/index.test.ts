import { mkdtemp, mkdir, readFile as fsReadFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAX_BYTES, OUTSIDE, readFile } from '.'

let base: string
let cwd: string
let outside: string // a second temp dir whose files exist and are readable
let sibling: string // shares cwd's name as a prefix

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'opm-files-'))
  cwd = join(base, 'project')
  outside = await mkdtemp(join(tmpdir(), 'opm-files-outside-'))
  sibling = join(base, 'project-evil')
  await mkdir(join(cwd, 'src'), { recursive: true })
  await mkdir(sibling)
  await writeFile(join(cwd, 'src', 'a.ts'), 'const a = 1\n')
  await writeFile(join(cwd, '..notes.txt'), 'dots in the name\n')
  await writeFile(join(outside, 'key.txt'), 'secret\n')
  await writeFile(join(sibling, 'key.txt'), 'secret\n')
  await writeFile(join(cwd, 'big.txt'), Buffer.alloc(MAX_BYTES + 1, 'a'))
  await writeFile(join(cwd, 'bin.dat'), Buffer.from([0x50, 0x4b, 0x00, 0x03]))
  await writeFile(join(cwd, 'bom8.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('héllo\n')]))
  await writeFile(join(cwd, 'le16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo\n', 'utf16le')]))
  await writeFile(join(cwd, 'be16.txt'), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('héllo\n', 'utf16le').swap16()]))
  await symlink(outside, join(cwd, 'junction-out'), 'junction')
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('readFile', () => {
  it('returns the text of a file inside cwd, relative or absolute', async () => {
    expect(await readFile(cwd, 'src/a.ts')).toEqual({ text: 'const a = 1\n' })
    expect(await readFile(cwd, join(cwd, 'src', 'a.ts'))).toEqual({ text: 'const a = 1\n' })
    expect(await readFile(cwd, '..notes.txt')).toEqual({ text: 'dots in the name\n' })
  })

  it('refuses existing, readable files outside cwd with one fixed message', async () => {
    expect(await fsReadFile(join(outside, 'key.txt'), 'utf8')).toBe('secret\n') // the targets really are readable
    expect(await fsReadFile(join(sibling, 'key.txt'), 'utf8')).toBe('secret\n')
    for (const p of [
      join('..', 'project-evil', 'key.txt'),
      'src/../../project-evil/key.txt',
      join(outside, 'key.txt'),
      join(sibling, 'key.txt'),
      join(outside, 'no-such-file.txt') // same answer whether or not it exists
    ]) {
      expect(await readFile(cwd, p), p).toEqual({ error: OUTSIDE })
    }
  })

  it('refuses other drives and UNC shares before touching them', async () => {
    const drive = parse(cwd).root.toUpperCase().startsWith('Z') ? 'Y:\\x.txt' : 'Z:\\x.txt'
    expect(await readFile(cwd, drive)).toEqual({ error: OUTSIDE })
    const t = Date.now()
    expect(await readFile(cwd, '\\\\opm-no-such-host.invalid\\share\\x.txt')).toEqual({ error: OUTSIDE })
    expect(Date.now() - t).toBeLessThan(200) // refused lexically, no SMB lookup
  })

  it('refuses a junction or symlink inside cwd that points outside', async () => {
    expect(await readFile(cwd, 'junction-out/key.txt')).toEqual({ error: OUTSIDE })
    // same answer when the outside target is missing: no way to probe what exists outside
    expect(await readFile(cwd, 'junction-out/no-such-file.txt')).toEqual({ error: OUTSIDE })
    expect(await readFile(cwd, 'junction-out/no-dir/deeper/x.txt')).toEqual({ error: OUTSIDE })
    let fileLink = true
    try {
      await symlink(join(outside, 'key.txt'), join(cwd, 'link.txt'), 'file')
    } catch {
      fileLink = false // file symlinks need Developer Mode or admin on Windows
    }
    if (fileLink) expect(await readFile(cwd, 'link.txt')).toEqual({ error: OUTSIDE })
  })

  it('explains missing files, folders, large and binary files', async () => {
    expect(await readFile(cwd, 'nope.ts')).toMatchObject({ error: expect.stringContaining('does not exist') })
    expect(await readFile(cwd, 'no-dir/deeper/nope.ts')).toMatchObject({ error: expect.stringContaining('does not exist') })
    expect(await readFile(cwd, 'src')).toMatchObject({ error: expect.stringContaining('folder') })
    expect(await readFile(cwd, '.')).toMatchObject({ error: expect.stringContaining('folder') })
    expect(await readFile(cwd, 'big.txt')).toMatchObject({ error: expect.stringContaining('too large') })
    expect(await readFile(cwd, 'bin.dat')).toMatchObject({ error: expect.stringContaining('binary') })
  })

  it('strips a UTF-8 BOM and decodes UTF-16 with a BOM', async () => {
    expect(await readFile(cwd, 'bom8.txt')).toEqual({ text: 'héllo\n' })
    expect(await readFile(cwd, 'le16.txt')).toEqual({ text: 'héllo\n' })
    expect(await readFile(cwd, 'be16.txt')).toEqual({ text: 'héllo\n' })
  })

  it('never throws', async () => {
    expect(await readFile(join(base, 'no-such-cwd'), 'a.ts')).toHaveProperty('error')
    expect(await readFile(cwd, '')).toHaveProperty('error')
    expect(await readFile(cwd, 'a\0b')).toHaveProperty('error')
    expect(await readFile(cwd, 42 as unknown as string)).toHaveProperty('error')
  })
})
