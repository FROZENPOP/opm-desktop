import type { ImageContent } from '../../store'

// Rules from ARCHITECTURE.md "v2 rules", Attachments.
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_IMAGES = 5
export const MAX_TEXT_BYTES = 200 * 1024

interface Base {
  id: number
  name: string
  size: number
}
export type ImageAttachment = Base & { kind: 'image'; mimeType: string; data: string }
export type TextAttachment = Base & { kind: 'text'; text: string }
export type Attachment = ImageAttachment | TextAttachment

let nextId = 1

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function base64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const isPdf = (f: File): boolean => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)

/**
 * Read files into attachments, given the ones already in the composer. Each refused file gets one message that
 * names it.
 */
export async function readAttachments(
  files: File[],
  current: Attachment[]
): Promise<{ added: Attachment[]; errors: string[] }> {
  const added: Attachment[] = []
  const errors: string[] = []
  let images = current.filter((a) => a.kind === 'image').length
  for (const file of files) {
    const { name, size } = file
    if (IMAGE_TYPES.includes(file.type)) {
      if (size > MAX_IMAGE_BYTES) errors.push(`${name} is ${formatSize(size)}; images can be at most 10 MB.`)
      else if (images >= MAX_IMAGES) errors.push(`${name} wasn't added: at most ${MAX_IMAGES} images per message.`)
      else {
        images++
        const data = base64(new Uint8Array(await file.arrayBuffer()))
        added.push({ id: nextId++, kind: 'image', name, size, mimeType: file.type, data })
      }
      continue
    }
    if (isPdf(file)) {
      errors.push(`${name} is a PDF; only images and text files can be attached.`)
      continue
    }
    if (size > MAX_TEXT_BYTES) {
      errors.push(`${name} is ${formatSize(size)}; text files can be at most 200 KB.`)
      continue
    }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    } catch {
      text = '\0'
    }
    if (text.includes('\0')) errors.push(`${name} isn't a text file (binary or not UTF-8); it can't be attached.`)
    else added.push({ id: nextId++, kind: 'text', name, size, text })
  }
  return { added, errors }
}

export const toImages = (attachments: Attachment[]): ImageContent[] =>
  attachments.flatMap((a) => (a.kind === 'image' ? [{ type: 'image' as const, data: a.data, mimeType: a.mimeType }] : []))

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
