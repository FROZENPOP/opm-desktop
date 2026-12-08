import { describe, expect, it } from 'vitest'
import { inlineFiles, readAttachments, splitFiles, toImages, type Attachment } from './attachments'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const file = (name: string, type: string, bytes: BlobPart): File => new File([bytes], name, { type })
const big = (n: number): BlobPart => new Uint8Array(n)

describe('readAttachments', () => {
  it('1. reads an image as base64 with its mime type', async () => {
    const { added, errors } = await readAttachments([file('shot.png', 'image/png', PNG)], [])
    expect(errors).toEqual([])
    expect(toImages(added)).toEqual([{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }])
  })

  it('2. refuses over-size images, a sixth image, PDFs and binaries, naming each file', async () => {
    const five = await readAttachments(
      ['a', 'b', 'c', 'd'].map((n) => file(`${n}.webp`, 'image/webp', PNG)),
      []
    )
    const { added, errors } = await readAttachments(
      [
        file('huge.jpg', 'image/jpeg', big(10 * 1024 * 1024 + 1)),
        file('e.gif', 'image/gif', PNG),
        file('f.png', 'image/png', PNG),
        file('doc.pdf', 'application/pdf', '%PDF-1.7'),
        file('app.exe', 'application/octet-stream', new Uint8Array([0x4d, 0x5a, 0x00, 0x01])),
        file('big.log', 'text/plain', 'x'.repeat(200 * 1024 + 1))
      ],
      five.added
    )
    expect(added.map((a) => a.name)).toEqual(['e.gif'])
    expect(errors).toEqual([
      'huge.jpg is 10.0 MB; images can be at most 10 MB.',
      "f.png wasn't added: at most 5 images per message.",
      'doc.pdf is a PDF; only images and text files can be attached.',
      "app.exe isn't a text file (binary or not UTF-8); it can't be attached.",
      'big.log is 200.0 KB; text files can be at most 200 KB.'
    ])
  })

  it('3. reads UTF-8 text files of any type; refuses invalid UTF-8 and NUL bytes', async () => {
    const { added, errors } = await readAttachments(
      [
        file('notes.md', '', 'héllo\n'),
        file('latin1.txt', 'text/plain', new Uint8Array([0x68, 0xe9, 0x6c])),
        file('nul.txt', 'text/plain', 'a\0b')
      ],
      []
    )
    expect(added).toMatchObject([{ kind: 'text', name: 'notes.md', text: 'héllo\n' }])
    expect(errors).toEqual([
      "latin1.txt isn't a text file (binary or not UTF-8); it can't be attached.",
      "nul.txt isn't a text file (binary or not UTF-8); it can't be attached."
    ])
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

  it('toImages keeps only images', () => {
    const list: Attachment[] = [{ id: 1, kind: 'text', name: 'a', size: 1, text: 'a' }]
    expect(toImages(list)).toEqual([])
  })
})
