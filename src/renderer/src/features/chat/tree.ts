// /tree: Pi's session tree (get_tree) as one row per user message and reply, indented where it branches.
import type { TreeNode } from './api'

export interface TreeRow {
  id: string
  role: 'user' | 'assistant'
  text: string
  time: string
  depth: number
  /** On the path from the root to the current point (Pi's leafId). */
  onBranch: boolean
  /** The current point: the leaf, or the nearest shown entry above it. */
  current: boolean
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((b: unknown) =>
      typeof b === 'object' && b !== null && 'type' in b && b.type === 'text' && 'text' in b && typeof b.text === 'string' ? [b.text] : []
    )
    .join(' ')
}

const firstLine = (t: string): string => t.split('\n').map((l) => l.trim()).find(Boolean) ?? ''

/** A user message, or a reply with text; tool results, tool-only turns and non-message entries are passed through. */
function shown(n: TreeNode): { role: 'user' | 'assistant'; text: string } | undefined {
  const m = n.entry.type === 'message' ? n.entry.message : undefined
  if (m?.role !== 'user' && m?.role !== 'assistant') return undefined
  const text = firstLine(textOf(m.content))
  if (m.role === 'assistant' && !text) return undefined
  return { role: m.role, text: text || '(no text)' }
}

function timeOf(iso: string, now: Date): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** The nearest shown nodes under `nodes`, looking through hidden ones. Iterative: chains can be long. */
function visible(nodes: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = []
  const stack = [...nodes].reverse()
  while (stack.length) {
    const n = stack.pop() as TreeNode
    if (shown(n)) out.push(n)
    else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i])
  }
  return out
}

/**
 * Rows in reading order. A chain stays at one depth; where an entry has more than one (shown) child, each child's
 * branch goes one level deeper.
 */
export function treeRows(tree: TreeNode[], leafId: string | null, now = new Date()): TreeRow[] {
  const parent = new Map<string, string | null>()
  const all = [...tree]
  while (all.length) {
    const n = all.pop() as TreeNode
    parent.set(n.entry.id, n.entry.parentId)
    all.push(...n.children)
  }
  const branch = new Set<string>()
  for (let id = leafId; id && !branch.has(id); id = parent.get(id) ?? null) branch.add(id)

  const rows: TreeRow[] = []
  const roots = visible(tree)
  const stack = roots.map((node) => ({ node, depth: roots.length > 1 ? 1 : 0 })).reverse()
  while (stack.length) {
    const { node, depth } = stack.pop() as { node: TreeNode; depth: number }
    const s = shown(node)
    if (!s) continue
    rows.push({
      id: node.entry.id,
      role: s.role,
      text: s.text,
      time: timeOf(node.entry.timestamp, now),
      depth,
      onBranch: branch.has(node.entry.id),
      current: false
    })
    const kids = visible(node.children)
    const d = kids.length > 1 ? depth + 1 : depth
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ node: kids[i], depth: d })
  }
  // The current point: the deepest shown entry on the branch.
  const current = [...rows].reverse().find((r) => r.onBranch)
  if (current) current.current = true
  return rows
}
