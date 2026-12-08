// opm-context: keeps a small local model's context lean. Caps tool output and compacts early.
// Contract in ARCHITECTURE.md ("Bundled Pi extensions"). Runs inside Pi's process; Node built-ins only.
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from '@earendil-works/pi-coding-agent'

/** Most characters of text a read, grep, find, ls or bash result may put in the context. */
export const OUTPUT_CAP = 8_000

/** How to narrow a search or listing that was cut. */
const NARROW: Record<string, string> = {
  grep: 'search a smaller path, add a glob, or use a more specific pattern',
  find: 'search a smaller path or use a more specific pattern',
  ls: 'list a subfolder'
}

const count = (n: number): string => n.toLocaleString('en-US')

function fullOutputPath(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null || !('fullOutputPath' in details)) return undefined
  return typeof details.fullOutputPath === 'string' ? details.fullOutputPath : undefined
}

/**
 * The text a tool result should carry instead of `text`, or undefined to leave it as it is.
 * read, grep, find and ls keep the start (cut at a line end when there is one), bash keeps the end;
 * each cut text gets one line saying how much was cut and how to see more.
 */
export function capText(toolName: string, input: Record<string, unknown>, text: string, details: unknown): string | undefined {
  if (text.length <= OUTPUT_CAP) return undefined
  const cut = (kept: string): string => `[opm-context: cut ${count(text.length - kept.length)} of ${count(text.length)} characters.`

  if (toolName === 'bash') {
    const kept = text.slice(-OUTPUT_CAP)
    const file = fullOutputPath(details)
    const more = file
      ? `The full output is in ${file}; read it with read (offset and limit) or search it with grep.`
      : 'To see the rest, run the command again piped through head, tail or findstr.'
    return `${cut(kept)} Showing the end. ${more}]\n${kept}`
  }
  if (toolName !== 'read' && !(toolName in NARROW)) return undefined

  const lineEnd = text.lastIndexOf('\n', OUTPUT_CAP)
  const kept = lineEnd > 0 ? text.slice(0, lineEnd) : text.slice(0, OUTPUT_CAP)
  if (toolName !== 'read') return `${kept}\n${cut(kept)} To see more, ${NARROW[toolName]}.]`

  // read's text is the file's lines from `offset` (1-based) on, without line numbers.
  const start = typeof input.offset === 'number' && input.offset >= 1 ? Math.floor(input.offset) : 1
  if (lineEnd <= 0) {
    return `${kept}\n${cut(kept)} Line ${start} alone is longer than that. To read on, call read with offset=${start + 1}.]`
  }
  const lines = kept.split('\n').length
  return `${kept}\n${cut(kept)} Showing lines ${start}-${start + lines - 1}. To read on, call read with offset=${start + lines} and limit=${lines}.]`
}

/** The tool_result handler: a patch with the capped text, or undefined to keep the result. */
export function capResult(event: ToolResultEvent): ToolResultEventResult | undefined {
  // Errors and results with images stay whole.
  if (event.isError || event.content.some((part) => part.type !== 'text')) return undefined
  const text = event.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
  const capped = capText(event.toolName, event.input, text, event.details)
  if (capped === undefined) return undefined
  // details are left out of the patch, so they stay. Replacing content drops structuredContent
  // unless it is returned again; it is for scripts, not the model, so it goes back unchanged.
  const content = [{ type: 'text' as const, text: capped }]
  return event.structuredContent === undefined ? { content } : { content, structuredContent: event.structuredContent }
}

export default function opmContext(pi: ExtensionAPI): void {
  pi.on('tool_result', (event) => capResult(event))
}
