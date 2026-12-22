import { mkdtemp, mkdir, readFile as fsReadFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse, toNamespacedPath } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pathToFileURL } from 'node:url'
import { MAX_BYTES, MAX_IMAGE_BYTES, OUTSIDE, readFile, readImage } from '.'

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

  it.skipIf(process.platform !== 'win32')('refuses other drives before touching them', async () => {
    const drive = parse(cwd).root.toUpperCase().startsWith('Z') ? 'Y:\\x.txt' : 'Z:\\x.txt'
    expect(await readFile(cwd, drive)).toEqual({ error: OUTSIDE })
  })

  it('refuses UNC shares before touching them', async () => {
    const t = Date.now()
    expect(await readFile(cwd, '\\\\opm-no-such-host.invalid\\share\\x.txt')).toEqual({ error: OUTSIDE })
    expect(await readFile(cwd, '//opm-no-such-host.invalid/share/x.txt')).toEqual({ error: OUTSIDE })
    expect(Date.now() - t).toBeLessThan(200) // refused lexically, no SMB lookup
  })

  // \\?\C:\… is a local device path, not a share.
  it.skipIf(process.platform !== 'win32')('still reads \\\\?\\C:\\… paths inside a session folder', async () => {
    const device = toNamespacedPath(cwd)
    expect(device.startsWith('\\\\?\\')).toBe(true)
    expect(await readFile(device, join(device, 'src', 'a.ts'))).toEqual({ text: 'const a = 1\n' })
    expect(await readFile(device, join(toNamespacedPath(outside), 'key.txt'))).toEqual({ error: OUTSIDE })
  })

  // Two slashes before a path that is inside: macOS would collapse them and read the file.
  it.skipIf(process.platform === 'win32')('refuses a path inside cwd typed with two slashes', async () => {
    expect(await readFile(cwd, '/' + join(cwd, 'src', 'a.ts'))).toEqual({ error: OUTSIDE })
    expect(await readImage(cwd, 'file:///' + join(cwd, 'src', 'a.ts'))).toEqual({ error: OUTSIDE })
    expect(await readFile(cwd, '\\\\src\\a.ts')).toEqual({ error: OUTSIDE })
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

describe('readImage', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  let img: string // a folder inside cwd with images

  beforeAll(async () => {
    img = join(cwd, 'img')
    await mkdir(img)
    await writeFile(join(img, 'chart.png'), PNG)
    await writeFile(join(img, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))
    await writeFile(join(img, 'anim.gif'), Buffer.from('GIF89a\x01\x00', 'latin1'))
    await writeFile(join(img, 'pic.webp'), Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1'))
    await writeFile(join(img, 'jpeg-named.png'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await writeFile(join(img, 'text.png'), 'not an image\n')
    await writeFile(join(img, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await writeFile(join(img, 'big.png'), Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]))
    await writeFile(join(outside, 'out.png'), PNG)
  })

  const ok = { data: PNG.toString('base64'), mimeType: 'image/png' }

  it('reads an image inside cwd by relative path, absolute path and file: URL', async () => {
    expect(await readImage(cwd, 'img/chart.png')).toEqual(ok)
    expect(await readImage(cwd, './img/chart.png')).toEqual(ok)
    expect(await readImage(cwd, join(img, 'chart.png'))).toEqual(ok)
    expect(await readImage(cwd, pathToFileURL(join(img, 'chart.png')).href)).toEqual(ok)
    const slash = process.platform === 'win32' ? '/' : '' // file:///C:/… and file:///Users/…
    expect(await readImage(cwd, `file://${slash}${join(img, 'chart.png').replace(/\\/g, '/')}`)).toEqual(ok)
  })

  it('decides the type from the first bytes, not the extension', async () => {
    expect(await readImage(cwd, 'img/photo.jpg')).toMatchObject({ mimeType: 'image/jpeg' })
    expect(await readImage(cwd, 'img/anim.gif')).toMatchObject({ mimeType: 'image/gif' })
    expect(await readImage(cwd, 'img/pic.webp')).toMatchObject({ mimeType: 'image/webp' })
    expect(await readImage(cwd, 'img/jpeg-named.png')).toMatchObject({ mimeType: 'image/jpeg' })
    expect(await readImage(cwd, 'img/text.png')).toEqual({ error: "img/text.png isn't a PNG, JPEG, GIF or WebP image." })
    expect(await readImage(cwd, 'img/pic.svg')).toEqual({ error: "img/pic.svg isn't a PNG, JPEG, GIF or WebP image." })
  })

  it('refuses a file over 10 MB', async () => {
    expect(await readImage(cwd, 'img/big.png')).toEqual({ error: 'img/big.png is too large to show (over 10 MB).' })
  })

  it('refuses paths outside cwd, links pointing out, network paths and file URLs with a host', async () => {
    for (const p of [
      '../outside.png',
      join(outside, 'out.png'),
      pathToFileURL(join(outside, 'out.png')).href,
      'junction-out/out.png',
      '\\\\opm-no-such-host.invalid\\share\\x.png',
      'file://opm-no-such-host.invalid/share/x.png'
    ]) {
      expect(await readImage(cwd, p), p).toEqual({ error: OUTSIDE })
    }
  })

  it('explains a missing file and never throws', async () => {
    expect(await readImage(cwd, 'img/nope.png')).toEqual({ error: 'img/nope.png does not exist.' })
    expect(await readImage(cwd, 'file:///%')).toHaveProperty('error')
    expect(await readImage(cwd, '')).toHaveProperty('error')
    expect(await readImage(cwd, 42 as unknown as string)).toHaveProperty('error')
  })
})
