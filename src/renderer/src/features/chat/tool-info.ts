// Pure helpers for tool-call rows.
import type { ImageContent } from '../../store'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** One short line describing a call: the command for bash, the path for file tools, else the first string argument. */
export function argSummary(toolName: string, args: unknown): string {
  if (!isRecord(args)) return ''
  const pick = (k: string): string | undefined => (typeof args[k] === 'string' ? (args[k] as string) : undefined)
  const s =
    (toolName === 'bash' ? pick('command') : undefined) ??
    pick('path') ??
    pick('file_path') ??
    pick('pattern') ??
    Object.values(args).find((v): v is string => typeof v === 'string') ??
    ''
  const line = s.split('\n')[0]
  return line.length > 120 ? line.slice(0, 119) + '…' : line
}

/** The text of a tool result ({ content: [{ type: 'text', text }] }), a toolResult message, or a plain string. */
export function outputText(result: unknown): string {
  if (typeof result === 'string') return result
  if (!isRecord(result) || !Array.isArray(result.content)) return ''
  return result.content
    .map((b: unknown) => (isRecord(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** The png, jpeg, gif and webp image blocks of a tool result or toolResult message; malformed blocks are left out. */
export function toolImages(result: unknown): ImageContent[] {
  if (!isRecord(result) || !Array.isArray(result.content)) return []
  return result.content.filter(
    (b: unknown): b is ImageContent =>
      isRecord(b) &&
      b.type === 'image' &&
      typeof b.mimeType === 'string' &&
      IMAGE_TYPES.has(b.mimeType) &&
      typeof b.data === 'string' &&
      b.data.length % 4 === 0 &&
      BASE64.test(b.data)
  )
}

/**
 * The head of a long text, so an expanded row never lays out megabytes (laying out a 5,000-line write took seconds
 * per frame, and following the stream forced that layout on every delta): at most `maxLines` lines and `maxChars`
 * characters. `more` says what was left out ('' if nothing): lines when cut at a line end, else KB (one long JSON line).
 */
export function clip(text: string, maxLines = 100, maxChars = 10_000): { text: string; more: string } {
  const lines = text.replace(/\n$/, '').split('\n')
  const head = lines.slice(0, maxLines).join('\n')
  if (head.length > maxChars) return { text: head.slice(0, maxChars), more: `${Math.ceil((text.length - maxChars) / 1024).toLocaleString()} KB more` }
  const hidden = lines.length - maxLines
  if (hidden > 0) return { text: head, more: `${hidden.toLocaleString()} more ${hidden === 1 ? 'line' : 'lines'}` }
  return { text, more: '' }
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** Tools whose rows open the diff pane. */
export const opensDiff = (toolName: string): boolean => toolName === 'edit' || toolName === 'write'
