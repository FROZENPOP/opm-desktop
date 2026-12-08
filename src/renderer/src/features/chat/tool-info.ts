// Pure helpers for tool-call rows.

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

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

/** Tools whose rows open the diff pane. */
export const opensDiff = (toolName: string): boolean => toolName === 'edit' || toolName === 'write'
