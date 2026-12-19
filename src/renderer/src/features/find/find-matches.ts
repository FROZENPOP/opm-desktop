// Find in the conversation: the ranges of the transcript's visible text that match a query, ignoring case.

/** Elements that flow inside a line of text: a match may cross them ("foo **bar**" matches "foo bar"). */
const INLINE = new Set(['A', 'ABBR', 'B', 'CODE', 'DEL', 'EM', 'I', 'INS', 'KBD', 'MARK', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'U'])

/** Text that isn't read as conversation: button labels (collapsed rows' heads, copy buttons), hidden copies. */
const SKIP = 'button, [aria-hidden="true"], [hidden], style, script'

/** The block a text node belongs to: its nearest ancestor that isn't inline. */
function blockOf(node: Node): Node | null {
  let el = node.parentElement
  while (el && INLINE.has(el.tagName)) el = el.parentElement
  return el
}

/**
 * Every match of `query` in the text under `root`, in document order, never overlapping and never spanning two
 * blocks. Matching is case-insensitive.
 */
export function findRanges(root: Element, query: string): Range[] {
  const needle = query.toLowerCase()
  if (!needle) return []
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  const ranges: Range[] = []
  // One run of consecutive text nodes in the same block: their joined lowercase text and where each node starts.
  let block: Node | null | undefined
  let text = ''
  let nodes: { node: Text; at: number }[] = []

  const locate = (pos: number, end: boolean): [Text, number] => {
    // The last node starting before pos (at pos for a start, so a match never begins at the end of a node).
    let i = nodes.length - 1
    while (i > 0 && (end ? nodes[i].at >= pos : nodes[i].at > pos)) i--
    return [nodes[i].node, pos - nodes[i].at]
  }
  const flush = (): void => {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      const r = doc.createRange()
      r.setStart(...locate(at, false))
      r.setEnd(...locate(at + needle.length, true))
      ranges.push(r)
    }
    text = ''
    nodes = []
  }

  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text
    const b = blockOf(node)
    if (b !== block) flush()
    block = b
    // ponytail: a node whose lowercase form changes length (Turkish İ) is matched as written, so offsets stay right.
    const lower = node.data.toLowerCase()
    nodes.push({ node, at: text.length })
    text += lower.length === node.data.length ? lower : node.data
  }
  flush()
  return ranges
}

/** Which of `ranges` is the same match as `old` (same start and end), or else the first one after where it began. */
export function sameMatch(ranges: Range[], old: Range | undefined): number {
  if (!old || !ranges.length) return 0
  try {
    const same = ranges.findIndex(
      (r) => r.compareBoundaryPoints(Range.START_TO_START, old) === 0 && r.compareBoundaryPoints(Range.END_TO_END, old) === 0
    )
    if (same !== -1) return same
    const after = ranges.findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, old) >= 0)
    return after === -1 ? ranges.length - 1 : after
  } catch {
    return 0 // the old match's text left the document
  }
}
