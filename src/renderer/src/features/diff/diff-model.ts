import { diffLines, parsePatch } from 'diff'
import type { SessionState, ToolRun } from '../../store'

/** Rows rendered before "Show all": keeps huge diffs and files responsive. */
export const ROW_CAP = 2000

/** One line of a unified diff. `gap` separates hunks whose lines in between are unknown. */
export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'gap'
  text: string
  old?: number
  new?: number
}

export type Change = { path: string; lines: DiffLine[] } | { path: string; error: string } | { path: string; pending: true }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

const isFileChange = (run: ToolRun): boolean => run.toolName === 'edit' || run.toolName === 'write'

/** A tool call by id: the live run, or for a resumed session its toolCall block and toolResult message. */
export function findRun(session: SessionState, id: string): ToolRun | undefined {
  const live = session.tools[id]
  if (live) return live
  let run: ToolRun | undefined
  for (const m of session.messages) {
    if (m.role === 'assistant') {
      for (const b of m.content) {
        if (b.type === 'toolCall' && b.id === id) run = { toolCallId: id, toolName: b.name, args: b.arguments, state: 'running' }
      }
    } else if (m.role === 'toolResult' && m.toolCallId === id && run) {
      run = { ...run, result: { content: m.content, details: m.details }, isError: m.isError, state: m.isError ? 'error' : 'done' }
    }
  }
  return run
}

export function changePath(run: ToolRun): string {
  return (isObj(run.args) && str(run.args.path)) || ''
}

/** Split text into lines, without the empty line after a trailing newline. */
function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

function errorText(result: unknown): string {
  const parts = isObj(result) && Array.isArray(result.content) ? result.content : []
  const text = parts.map((p: unknown) => (isObj(p) && p.type === 'text' ? (str(p.text) ?? '') : '')).join('\n').trim()
  return text || 'The tool call failed.'
}

const lineNo = (v: number): boolean => Number.isInteger(v) && v >= 0

/**
 * Lines of Pi's unified patch (edit result `details.patch`), with real file line numbers. Undefined when the patch is
 * malformed (jsdiff throws on bad hunk counts; negative starts, hunks out of order and empty patches are refused here).
 */
export function linesFromPatch(patch: string): DiffLine[] | undefined {
  let files
  try {
    files = parsePatch(patch)
  } catch {
    return undefined
  }
  const out: DiffLine[] = []
  let end = 0 // hunks must not go backwards or overlap
  for (const file of files) {
    for (const hunk of file.hunks) {
      if (!lineNo(hunk.oldStart) || !lineNo(hunk.newStart) || hunk.oldStart < end) return undefined
      if (out.length) out.push({ kind: 'gap', text: '' })
      let o = hunk.oldStart
      let n = hunk.newStart
      for (const l of hunk.lines) {
        const text = l.slice(1)
        if (l[0] === '+') out.push({ kind: 'add', text, new: n++ })
        else if (l[0] === '-') out.push({ kind: 'del', text, old: o++ })
        else if (l[0] === ' ') out.push({ kind: 'ctx', text, old: o++, new: n++ })
      }
      end = o
    }
  }
  return out.some((l) => l.kind === 'add' || l.kind === 'del') ? out : undefined
}

/** Fallback for an edit without Pi's patch (still running, or an older Pi): diff each oldText/newText pair. Line numbers are unknown. */
function linesFromEdits(edits: { oldText: string; newText: string }[]): DiffLine[] {
  const out: DiffLine[] = []
  for (const e of edits) {
    if (out.length) out.push({ kind: 'gap', text: '' })
    for (const part of diffLines(e.oldText, e.newText)) {
      const kind = part.added ? 'add' : part.removed ? 'del' : 'ctx'
      for (const text of splitLines(part.value)) out.push({ kind, text })
    }
  }
  return out
}

function editsOf(args: unknown): { oldText: string; newText: string }[] {
  if (!isObj(args)) return []
  const list = Array.isArray(args.edits) ? args.edits : [args]
  return list.flatMap((e: unknown) => {
    const oldText = isObj(e) ? str(e.oldText) : undefined
    const newText = isObj(e) ? str(e.newText) : undefined
    return oldText !== undefined && newText !== undefined ? [{ oldText, newText }] : []
  })
}

/** The change an edit or write tool call made, as diff lines. */
export function toChange(run: ToolRun): Change {
  const path = changePath(run)
  if (!isFileChange(run)) return { path, error: `This ${run.toolName} call does not change a file, so there is no diff to show.` }
  if (run.isError) return { path, error: errorText(run.result) }
  // Still running: the arguments may not have arrived yet. Finished without them: say so instead of waiting forever.
  const missing: Change = run.state === 'running' ? { path, pending: true } : { path, error: 'Pi did not report what this call changed.' }
  const args = isObj(run.args) ? run.args : {}
  if (run.toolName === 'write') {
    const content = str(args.content)
    if (content === undefined) return missing
    return { path, lines: splitLines(content).map((text, i) => ({ kind: 'add', text, new: i + 1 })) }
  }
  const details = isObj(run.result) && isObj(run.result.details) ? run.result.details : undefined
  const patch = str(details?.patch)
  const fromPatch = patch ? linesFromPatch(patch) : undefined
  if (fromPatch) return { path, lines: fromPatch }
  const edits = editsOf(run.args)
  if (edits.length) return { path, lines: linesFromEdits(edits) }
  return patch ? { path, error: 'Pi reported this change in a form that could not be read.' } : missing
}

export type Row = DiffLine | { kind: 'fold'; at: number; hidden: DiffLine[] }

/**
 * Collapse runs of unchanged lines to `context` lines around each change. A fold is keyed by the index of its
 * first hidden line (`at`); folds listed in `expanded` are shown in full.
 */
export function collapse(lines: DiffLine[], expanded: ReadonlySet<number>, context = 3): Row[] {
  const rows: Row[] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i].kind !== 'ctx') {
      rows.push(lines[i++])
      continue
    }
    let j = i
    while (j < lines.length && lines[j].kind === 'ctx') j++
    const atStart = i === 0 || lines[i - 1].kind === 'gap'
    const atEnd = j === lines.length || lines[j].kind === 'gap'
    const head = atStart ? 0 : context
    const tail = atEnd ? 0 : context
    const from = i + head
    const to = j - tail
    const fold = to - from > 0 && !expanded.has(from)
    // Loops, not push(...slice): spreading a long run overflows the call stack.
    for (let k = i; k < j; k++) {
      if (fold && k === from) rows.push({ kind: 'fold', at: from, hidden: lines.slice(from, to) })
      if (!fold || k < from || k >= to) rows.push(lines[k])
    }
    i = j
  }
  return rows
}

/** `path` relative to `cwd` when it is inside it, with forward slashes. */
export function relativePath(cwd: string, path: string): string {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const p = norm(path)
  const root = norm(cwd)
  if (p.toLowerCase().startsWith(root.toLowerCase() + '/')) return p.slice(root.length + 1)
  return p.replace(/^\.\//, '')
}

export const baseName = (path: string): string => path.replace(/\\/g, '/').split('/').pop() || path
