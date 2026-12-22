// opm-context: keeps a small local model's context lean. Caps tool output and compacts early.
// Contract in ARCHITECTURE.md ("Bundled Pi extensions"). Runs inside Pi's process; Node built-ins only.
import type { ExtensionAPI, ToolResultEvent, ToolResultEventResult } from '@earendil-works/pi-coding-agent'

/** Most characters of text a read, grep, find, ls, bash or powershell result may put in the context. */
export const OUTPUT_CAP = 8_000

/** After a run, compact once context use is above this share of the model's context window. */
export const COMPACT_AT = 0.7

/** How to narrow a search or listing that was cut. */
const NARROW: Record<string, string> = {
  grep: 'search a smaller path, add a glob, or use a more specific pattern',
  find: 'search a smaller path or use a more specific pattern',
  ls: 'list a subfolder'
}

/** Shell tools keep the end of their output; this is how to see another part of it. */
const PIPE: Record<string, string> = {
  bash: process.platform === 'darwin' ? 'head, tail or grep' : 'head, tail or findstr',
  powershell: 'Select-Object -First, Select-Object -Last or Select-String'
}

/** The note Pi's read appends when it stops early: "[Showing lines a-b of n…]" or "[k more lines in file…]". */
const PI_READ_NOTE = /\n\n\[(?:Showing lines \d+-\d+ of \d+|\d+ more lines in file)[^\n\]]*Use offset=\d+ to continue\.\]$/

const count = (n: number): string => n.toLocaleString('en-US')

function fullOutputPath(details: unknown): string | undefined {
  if (typeof details !== 'object' || details === null || !('fullOutputPath' in details)) return undefined
  return typeof details.fullOutputPath === 'string' ? details.fullOutputPath : undefined
}

/**
 * The text a tool result should carry instead of `text`, or undefined to leave it as it is.
 * read, grep, find and ls keep the start (cut at a line end when there is one), bash and powershell keep the end;
 * each cut text gets one line saying how much was cut and how to see more.
 */
export function capText(toolName: string, input: Record<string, unknown>, result: string, details: unknown): string | undefined {
  // Pi's own read note after the file text says how to read on already. It doesn't count toward the
  // cap, and it comes off before the kept lines are counted (its "\n\n" isn't a file line).
  const text = toolName === 'read' ? result.replace(PI_READ_NOTE, '') : result
  if (text.length <= OUTPUT_CAP) return undefined
  const cut = (kept: string): string => `[opm-context: cut ${count(text.length - kept.length)} of ${count(text.length)} characters.`

  if (Object.hasOwn(PIPE, toolName)) {
    const kept = text.slice(-OUTPUT_CAP)
    const file = fullOutputPath(details)
    const more = file
      ? `The full output is in ${file}; read it with read (offset and limit) or search it with grep.`
      : `To see the rest, run the command again piped through ${PIPE[toolName]}.`
    return `${cut(kept)} Showing the end. ${more}]\n${kept}`
  }
  if (toolName !== 'read' && !Object.hasOwn(NARROW, toolName)) return undefined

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

  // Early compaction. ctx.compact() aborts a run in progress, so it waits for agent_settled.
  // armed: a crossing above COMPACT_AT may compact; it re-arms once usage is seen at or below it.
  let armed = true
  let compacting = false
  pi.on('agent_settled', (event, ctx) => {
    if (event.aborted || compacting) return
    const usage = ctx.getContextUsage()
    // tokens is null right after a compaction, until the next reply.
    if (!usage || usage.tokens === null || usage.contextWindow <= 0) return
    if (usage.tokens <= usage.contextWindow * COMPACT_AT) {
      armed = true
      return
    }
    if (!armed || pi.getSettings().compaction?.enabled === false) return
    armed = false
    compacting = true
    ctx.compact({
      onComplete: () => {
        compacting = false
      },
      onError: (error) => {
        compacting = false
        ctx.ui.notify(`Early compaction failed: ${error.message}`, 'error')
      }
    })
  })
}
