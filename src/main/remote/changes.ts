// What edit and write tool calls changed, as the phone's Changes screen shows it. Pi's edit result carries a unified
// patch (`details.patch`) with real line numbers; a write is its whole content, added. The patch reading follows the
// renderer's diff model (features/diff/diff-model.ts), which main can't import.
import { diffLines, parsePatch } from 'diff'
import { REMOTE_LIMITS, type RemoteDiffLine, type RemoteFileChange } from '../../shared/remote'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

const lineNo = (v: number): boolean => Number.isInteger(v) && v >= 0

/** Lines of Pi's unified patch with real line numbers; undefined when the patch is malformed or changes nothing. */
export function linesFromPatch(patch: string): RemoteDiffLine[] | undefined {
  let files
  try {
    files = parsePatch(patch)
  } catch {
    return undefined
  }
  const out: RemoteDiffLine[] = []
  let end = 0
  for (const file of files) {
    for (const hunk of file.hunks) {
      if (!lineNo(hunk.oldStart) || !lineNo(hunk.newStart) || hunk.oldStart < end) return undefined
      let o = hunk.oldStart
      let n = hunk.newStart
      for (const l of hunk.lines) {
        const text = l.slice(1)
        if (l[0] === '+') out.push({ kind: 'add', n: n++, text })
        else if (l[0] === '-') out.push({ kind: 'del', n: o++, text })
        else if (l[0] === ' ') {
          out.push({ kind: 'same', n: n++, text })
          o++
        }
      }
      end = o
    }
  }
  return out.some((l) => l.kind !== 'same') ? out : undefined
}

/** Fallback for an edit without Pi's patch: each oldText/newText pair diffed, bounded, without line numbers. */
function linesFromEdits(args: unknown): RemoteDiffLine[] {
  if (!isObj(args)) return []
  const list = Array.isArray(args.edits) ? args.edits : [args]
  const out: RemoteDiffLine[] = []
  for (const e of list as unknown[]) {
    const oldText = isObj(e) ? str(e.oldText) : undefined
    const newText = isObj(e) ? str(e.newText) : undefined
    if (oldText === undefined || newText === undefined) continue
    const parts = diffLines(oldText, newText, { maxEditLength: 2000, timeout: 200 }) ?? [
      { value: oldText, removed: true, added: false, count: 0 },
      { value: newText, removed: false, added: true, count: 0 }
    ]
    for (const p of parts) for (const text of splitLines(p.value)) out.push({ kind: p.added ? 'add' : p.removed ? 'del' : 'same', text })
  }
  return out
}

export interface FileEdit {
  /** The tool item's id. */
  item: string
  tool: string
  args: unknown
  result: unknown
  isError?: boolean
}

export const editPath = (args: unknown): string | undefined => (isObj(args) ? str(args.path) : undefined)

/** The diff lines of one successful edit or write. */
export function editLines(e: Pick<FileEdit, 'tool' | 'args' | 'result'>): RemoteDiffLine[] {
  const args = isObj(e.args) ? e.args : {}
  if (e.tool === 'write') return splitLines(str(args.content) ?? '').map((text, i) => ({ kind: 'add', n: i + 1, text }))
  const details = isObj(e.result) && isObj(e.result.details) ? e.result.details : undefined
  const patch = str(details?.patch)
  return (patch && linesFromPatch(patch)) || linesFromEdits(e.args)
}

export function countLines(lines: RemoteDiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const l of lines) {
    if (l.kind === 'add') added++
    else if (l.kind === 'del') removed++
  }
  return { added, removed }
}

/** Edits grouped by file, files in the order they were first changed, at most `diffLines` lines per file. */
export function groupChanges(edits: FileEdit[], displayPath: (path: string) => string): RemoteFileChange[] {
  const files = new Map<string, RemoteFileChange & { lineCount: number }>()
  for (const e of edits) {
    if (e.isError || (e.tool !== 'edit' && e.tool !== 'write')) continue
    const raw = editPath(e.args)
    if (!raw) continue
    const path = displayPath(raw)
    let f = files.get(path)
    if (!f) files.set(path, (f = { path, added: 0, removed: 0, edits: [], lineCount: 0 }))
    const lines = editLines(e)
    const { added, removed } = countLines(lines)
    f.added += added
    f.removed += removed
    const room = REMOTE_LIMITS.diffLines - f.lineCount
    if (lines.length > room) f.cut = true
    const kept = lines.slice(0, Math.max(0, room))
    f.lineCount += kept.length
    f.edits.push({ item: e.item, lines: kept })
  }
  return [...files.values()].map(({ lineCount: _n, ...f }) => f)
}
