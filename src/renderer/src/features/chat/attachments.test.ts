// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { imageBlob, inlineFiles, limitImages, readAttachments, splitFiles, toImages, type Attachment } from './attachments'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const file = (name: string, type: string, ...parts: BlobPart[]): File => new File(parts, name, { type })
const zeros = (n: number): BlobPart => new Uint8Array(n)

describe('readAttachments', () => {
  it('1. reads an image as base64 with its mime type, and keeps the file for its thumbnail', async () => {
    const shot = file('shot.png', 'image/png', PNG)
    const { added, errors } = await readAttachments([shot])
    expect(errors).toEqual([])
    expect(toImages(added)).toEqual([{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }])
    expect(added[0]).toMatchObject({ kind: 'image', file: shot })
  })

  it('2. sniffs image bytes: png, jpeg, gif and webp pass; a mismatch with the type is refused', async () => {
    const { added, errors } = await readAttachments([
      file('a.jpg', 'image/jpeg', JPEG),
      file('b.gif', 'image/gif', 'GIF89a...'),
      file('c.webp', 'image/webp', 'RIFF\0\0\0\0WEBPVP8 '),
      file('fake.png', 'image/png', JPEG),
      file('note.gif', 'image/gif', 'hello')
    ])
    expect(added.map((a) => a.name)).toEqual(['a.jpg', 'b.gif', 'c.webp'])
    expect(errors).toEqual(["fake.png isn't a valid PNG image.", "note.gif isn't a valid GIF image."])
  })

  it('2. refuses over-size images, PDFs and binaries (a large binary gets the binary message), naming each file', async () => {
    const { added, errors } = await readAttachments([
      file('huge.png', 'image/png', PNG, zeros(10 * 1024 * 1024)),
      file('doc.pdf', 'application/pdf', '%PDF-1.7'),
      file('renamed.txt', 'text/plain', '%PDF-1.4\n'),
      file('app.exe', 'application/octet-stream', new Uint8Array([0x4d, 0x5a, 0x00, 0x01])),
      file('disk.img', '', zeros(5 * 1024 * 1024)),
      file('big.log', 'text/plain', 'x'.repeat(200 * 1024 + 1))
    ])
    expect(added).toEqual([])
    expect(errors).toEqual([
      'huge.png is 10.0 MB; images can be at most 10 MB.',
      'doc.pdf is a PDF; only images and text files can be attached.',
      'renamed.txt is a PDF; only images and text files can be attached.',
      "app.exe isn't a text file (binary or not UTF-8); it can't be attached.",
      "disk.img isn't a text file (binary or not UTF-8); it can't be attached.",
      'big.log is 200.0 KB; text files can be at most 200 KB.'
    ])
  })

  it('3. reads UTF-8 text files of any type; refuses invalid UTF-8 and NUL bytes, also past the first 8 KB', async () => {
    const long = 'é'.repeat(5000) // 10,000 bytes: the 8 KB sniff ends inside a character
    const { added, errors } = await readAttachments([
      file('notes.md', '', 'héllo\n'),
      file('long.txt', 'text/plain', long),
      file('latin1.txt', 'text/plain', new Uint8Array([0x68, 0xe9, 0x6c])),
      file('nul.txt', 'text/plain', 'a\0b'),
      file('late-nul.txt', 'text/plain', 'a'.repeat(9000), '\0')
    ])
    expect(added).toMatchObject([
      { kind: 'text', name: 'notes.md', text: 'héllo\n' },
      { kind: 'text', name: 'long.txt', text: long }
    ])
    expect(errors).toEqual([
      "latin1.txt isn't a text file (binary or not UTF-8); it can't be attached.",
      "nul.txt isn't a text file (binary or not UTF-8); it can't be attached.",
      "late-nul.txt isn't a text file (binary or not UTF-8); it can't be attached."
    ])
  })
})

describe('limitImages', () => {
  const img = (name: string): Attachment => ({ id: 0, kind: 'image', name, size: 1, mimeType: 'image/png', data: '', file: new Blob() })
  it('2. keeps images while there is room for five, and text files always', () => {
    const current = ['1', '2', '3', '4'].map(img)
    const text: Attachment = { id: 0, kind: 'text', name: 't.txt', size: 1, text: 't' }
    const { kept, errors } = limitImages(current, [img('5'), img('6'), text])
    expect(kept.map((a) => a.name)).toEqual(['5', 't.txt'])
    expect(errors).toEqual(["6 wasn't added: at most 5 images per message."])
  })
})

describe('inlineFiles and splitFiles', () => {
  it('3. inlines each file as a fenced block headed by its name, and splits it back', () => {
    const files = [
      { name: 'a.ts', text: 'const a = 1\n' },
      { name: 'README.md', text: 'Run:\n```sh\nnpm test\n```' },
      { name: 'empty.txt', text: '' }
    ]
    const message = inlineFiles('Review these', files)
    expect(message).toBe(
      'Review these\n\nFile: a.ts\n```\nconst a = 1\n```\n\nFile: README.md\n````\nRun:\n```sh\nnpm test\n```\n````\n\nFile: empty.txt\n```\n\n```'
    )
    expect(splitFiles(message)).toEqual({ text: 'Review these', files: [{ ...files[0], text: 'const a = 1' }, files[1], files[2]] })
    expect(splitFiles(inlineFiles('', [files[0]]))).toEqual({ text: '', files: [{ name: 'a.ts', text: 'const a = 1' }] })
    expect(splitFiles('plain ```code``` text')).toEqual({ text: 'plain ```code``` text', files: [] })
  })
})

it('imageBlob decodes base64 into a typed blob', async () => {
  const blob = imageBlob({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' })
  expect(blob.type).toBe('image/png')
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG)
  // The same image again (message_end after message_start: equal data, another object) reuses the decode.
  expect(imageBlob({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' })).toBe(blob)
  expect(imageBlob({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/gif' })).not.toBe(blob)
})
