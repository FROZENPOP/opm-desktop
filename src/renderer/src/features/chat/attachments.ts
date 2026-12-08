import type { ImageContent } from '../../store'

// Rules from ARCHITECTURE.md "v2 rules", Attachments.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_IMAGES = 5
export const MAX_TEXT_BYTES = 200 * 1024

/** Each accepted image type, and whether a file's first bytes are that format. */
const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => /^GIF8[79]a/.test(ascii(b, 0, 6)),
  'image/webp': (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP'
}
const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, to))

interface Base {
  id: number
  name: string
  size: number
}
/** `file` is kept for the thumbnail (an object URL), `data` (base64) for Pi. */
export type ImageAttachment = Base & { kind: 'image'; mimeType: string; data: string; file: Blob }
export type TextAttachment = Base & { kind: 'text'; text: string }
export type Attachment = ImageAttachment | TextAttachment

let nextId = 1

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Base64 without the data: prefix; FileReader encodes off the main thread. */
function base64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

const bytes = async (file: Blob): Promise<Uint8Array> => new Uint8Array(await file.arrayBuffer())

/** UTF-8 text without NUL, or undefined. `partial`: the bytes may end inside a character. */
function decodeText(b: Uint8Array, partial = false): string | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: partial })
    return text.includes('\0') ? undefined : text
  } catch {
    return undefined
  }
}

const isPdf = (f: File, head: Uint8Array): boolean =>
  f.type === 'application/pdf' || /\.pdf$/i.test(f.name) || ascii(head, 0, 5) === '%PDF-'

/**
 * Read files into attachments. Each refused file gets one message that names it. The count of images is not
 * checked here (see limitImages), so reads that overlap can't both count against the same snapshot.
 */
export async function readAttachments(files: File[]): Promise<{ added: Attachment[]; errors: string[] }> {
  const added: Attachment[] = []
  const errors: string[] = []
  for (const file of files) {
    const { name, size } = file
    const head = await bytes(file.slice(0, 8192))
    const magic = MAGIC[file.type]
    if (magic) {
      if (!magic(head)) errors.push(`${name} isn't a valid ${file.type.slice(6).toUpperCase()} image.`)
      else if (size > MAX_IMAGE_BYTES) errors.push(`${name} is ${formatSize(size)}; images can be at most 10 MB.`)
      else added.push({ id: nextId++, kind: 'image', name, size, mimeType: file.type, data: await base64(file), file })
      continue
    }
    if (isPdf(file, head)) errors.push(`${name} is a PDF; only images and text files can be attached.`)
    else if (decodeText(head, size > head.length) === undefined) errors.push(binary(name))
    else if (size > MAX_TEXT_BYTES) errors.push(`${name} is ${formatSize(size)}; text files can be at most 200 KB.`)
    else {
      const text = size > head.length ? decodeText(await bytes(file)) : decodeText(head)
      if (text === undefined) errors.push(binary(name))
      else added.push({ id: nextId++, kind: 'text', name, size, text })
    }
  }
  return { added, errors }
}
const binary = (name: string): string => `${name} isn't a text file (binary or not UTF-8); it can't be attached.`

/** Keep new attachments while there is room for their images next to the current ones. */
export function limitImages(current: Attachment[], added: Attachment[]): { kept: Attachment[]; errors: string[] } {
  let images = current.filter((a) => a.kind === 'image').length
  const kept: Attachment[] = []
  const errors: string[] = []
  for (const a of added) {
    if (a.kind === 'image' && images >= MAX_IMAGES) errors.push(`${a.name} wasn't added: at most ${MAX_IMAGES} images per message.`)
    else {
      if (a.kind === 'image') images++
      kept.push(a)
    }
  }
  return { kept, errors }
}

export const toImages = (attachments: Attachment[]): ImageContent[] =>
  attachments.flatMap((a) => (a.kind === 'image' ? [{ type: 'image' as const, data: a.data, mimeType: a.mimeType }] : []))

// Recent decodes by data: a user message arrives twice (message_start, message_end) as different objects.
// ponytail: last 20 images only; older ones decode again if their message re-mounts.
const blobs = new Map<string, Blob>()

/** A Blob of a base64 image, for an object URL (decoded once per image, not per render). */
export function imageBlob(image: ImageContent): Blob {
  const cached = blobs.get(image.data)
  if (cached?.type === image.mimeType) return cached
  const bin = atob(image.data)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  const blob = new Blob([out], { type: image.mimeType })
  blobs.set(image.data, blob)
  if (blobs.size > 20) blobs.delete(blobs.keys().next().value ?? '')
  return blob
}

/** A fence longer than any backtick run in the text, so the text can't close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length))
  return '`'.repeat(Math.max(3, longest + 1))
}

const HEADER = 'File: '

/** The message text with each text file appended as a fenced block headed by its name. */
export function inlineFiles(text: string, files: { name: string; text: string }[]): string {
  const blocks = files.map((f) => {
    const fence = fenceFor(f.text)
    return `${HEADER}${f.name}\n${fence}\n${f.text.replace(/\r?\n$/, '')}\n${fence}`
  })
  return [text, ...blocks].filter(Boolean).join('\n\n')
}

/** The inverse of inlineFiles: the typed text and the inlined files. */
export function splitFiles(message: string): { text: string; files: { name: string; text: string }[] } {
  const files: { name: string; text: string }[] = []
  const block = new RegExp(`(?:^|\\n\\n)${HEADER}([^\\n]+)\\n(\`{3,})\\n([\\s\\S]*?)\\n\\2(?=\\n\\n|$)`, 'g')
  const text = message.replace(block, (_m, name: string, _fence: string, body: string) => {
    files.push({ name, text: body })
    return ''
  })
  return { text: text.trim(), files }
}
