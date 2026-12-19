// Find in the conversation: the ranges of the transcript's visible text that match a query, ignoring case.

/** Elements that flow inside a line of text: a match may cross them ("foo **bar**" matches "foo bar"). */
const INLINE = new Set(['A', 'ABBR', 'B', 'CODE', 'DEL', 'EM', 'I', 'INS', 'KBD', 'MARK', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'U'])

/** Text that isn't read as conversation: button labels (collapsed rows' heads, copy buttons), hidden copies, labels. */
const SKIP = 'button, [aria-hidden="true"], [hidden], [data-no-find], style, script'

/** At most this many matches: more would cost too much per keystroke and overflow the Highlight constructor. */
export const MAX_MATCHES = 1000

/** Where a match is, independent of the DOM nodes holding it: [message (root child), occurrence in it]. */
export type MatchPosition = [number, number]

export type Matches = Range[] & { more: boolean }

/** The block a text node belongs to: its nearest ancestor that isn't inline. */
function blockOf(node: Node): Node | null {
  let el = node.parentElement
  while (el && INLINE.has(el.tagName)) el = el.parentElement
  return el
}

/** One character folded for matching: lower case, unless that changes its length (Turkish İ), then as written. */
function fold(ch: string): string {
  const lower = ch.toLowerCase()
  return lower.length === ch.length ? lower : ch
}
const foldAll = (s: string): string => Array.from(s, fold).join('')

const WS = /[ \t\n\r\f]/

/**
 * Every match of `query` in the text under `root`, in document order, never overlapping and never spanning two
 * blocks: up to `max`, with `more` set when there were others. Case is folded per character; whitespace collapses
 * as the page shows it, except in pre and pre-wrap text.
 */
export function findRanges(root: Element, query: string, max = MAX_MATCHES): Matches {
  const needle = foldAll(query)
  const ranges: Matches = Object.assign([] as Range[], { more: false })
  if (!needle) return ranges
  const doc = root.ownerDocument
  const view = doc.defaultView
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  // Whether an element's text keeps its whitespace; white-space is inherited, so per parent element, cached.
  const keeps = new Map<Element, boolean>()
  const keepsSpace = (el: Element): boolean => {
    let k = keeps.get(el)
    if (k === undefined) {
      const ws = view?.getComputedStyle(el).whiteSpace ?? ''
      k = !!el.closest('pre') || ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces'
      keeps.set(el, k)
    }
    return k
  }

  // One run of consecutive text nodes in the same block: its folded text, and for each character its node and offset.
  let block: Node | null | undefined
  let text = ''
  let nodes: Text[] = []
  let offsets: number[] = []
  let space = false // the last character is a collapsed run of whitespace
  const push = (c: string, node: Text, offset: number): void => {
    text += c
    nodes.push(node)
    offsets.push(offset)
  }
  const flush = (): boolean => {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      if (ranges.length === max) {
        ranges.more = true
        return true
      }
      const end = at + needle.length - 1
      const r = doc.createRange()
      r.setStart(nodes[at], offsets[at])
      r.setEnd(nodes[end], offsets[end] + 1)
      ranges.push(r)
    }
    text = ''
    nodes = []
    offsets = []
    space = false
    return false
  }

  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text
    const b = blockOf(node)
    if (b !== block && flush()) return ranges
    block = b
    const collapse = !node.parentElement || !keepsSpace(node.parentElement)
    const data = node.data
    for (let i = 0; i < data.length; ) {
      const ch = String.fromCodePoint(data.codePointAt(i)!)
      if (collapse && WS.test(ch)) {
        if (!space) push(' ', node, i)
        space = true
      } else {
        const f = fold(ch)
        for (let j = 0; j < f.length; j++) push(f[j], node, i + j)
        space = false
      }
      i += ch.length
    }
  }
  flush()
  return ranges
}

/** Each match's message (the child of `root` holding it) and how many matches come before it in that message. */
export function matchPositions(root: Element, ranges: Range[]): MatchPosition[] {
  const index = new Map(Array.from(root.childNodes, (c, i) => [c, i]))
  const out: MatchPosition[] = []
  for (const r of ranges) {
    let n: Node | null = r.startContainer
    while (n && n.parentNode !== root) n = n.parentNode
    const m = n ? (index.get(n as ChildNode) ?? -1) : -1
    const prev = out.at(-1)
    out.push([m, prev && prev[0] === m ? prev[1] + 1 : 0])
  }
  return out
}

/** The match at `pos`, or else the last one before it, or the first. */
export function nearest(positions: MatchPosition[], pos: MatchPosition | undefined): number {
  if (!pos) return 0
  let best = 0
  for (const [i, [m, k]] of positions.entries()) {
    if (m > pos[0] || (m === pos[0] && k > pos[1])) break
    best = i
  }
  return best
}
