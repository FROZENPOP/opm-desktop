// While a reply streams, its markdown is split into finished top-level blocks, each parsed once, and the block still
// growing, parsed again on each delta. So a delta costs the size of the last block, not of the whole reply. When the
// reply ends, Markdown renders one full parse instead, which also fixes what a split can't know while streaming
// (a reference link defined further down).
// One long block (a big code fence, a loose list) is never split; markdown.tsx throttles how often it is parsed.

export interface Blocks {
  /** The text these blocks were split from. */
  text: string
  /** Finished blocks; the array grows and earlier entries never change, so a block's text is stable. */
  done: string[]
  /** Where the growing block starts. */
  start: number
  /** Where the next line to look at starts. */
  pos: number
  /** The open code fence, if any. */
  fence?: { ch: string; len: number }
  prevBlank: boolean
}

// A fence may sit after list markers or quote markers ("- ```js"); a backtick fence's info has no backtick, so
// "```npm i```" on one line is inline code, not a fence.
const CONTAINER = String.raw`^\s*(?:(?:[*+-]|\d{1,9}[.)])\s+|>\s?)*`
const OPEN = [new RegExp(CONTAINER + '(`{3,})[^`]*$'), new RegExp(CONTAINER + '(~{3,})')]
const CLOSE = /^\s*(?:>\s?)*(`{3,}|~{3,})\s*$/
const LIST = /^([*+-]|\d{1,9}[.)])(\s|$)/
// HTML blocks (CommonMark types 1-5) that run on across blank lines until their end marker.
const HTML_OPEN: [RegExp, RegExp][] = [
  [/^ {0,3}<(script|pre|style|textarea)(\s|>|$)/i, /<\/(script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![A-Za-z]/, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/]
]

/** The growing block holds an HTML block that hasn't ended, so a blank line doesn't end it. */
function openHtml(block: string): boolean {
  return HTML_OPEN.some(([open, end]) => {
    const m = open.exec(block)
    return m !== null && !end.test(block.slice(m[0].length))
  })
}

/**
 * Split `text` into finished blocks and the growing tail, continuing from `prev` when `text` extends its text (the
 * usual streaming case), so each call only looks at the new lines.
 */
export function splitBlocks(text: string, prev?: Blocks): Blocks {
  const b: Blocks =
    prev && text.startsWith(prev.text)
      ? { ...prev, text, done: prev.done }
      : { text, done: [], start: 0, pos: 0, prevBlank: false }
  for (let nl = text.indexOf('\n', b.pos); nl !== -1; nl = text.indexOf('\n', b.pos)) {
    const line = text.slice(b.pos, nl)
    if (b.fence) {
      const m = CLOSE.exec(line)
      if (m && m[1][0] === b.fence.ch && m[1].length >= b.fence.len) b.fence = undefined
      b.prevBlank = false
    } else {
      const blank = line.trim() === ''
      // A new block starts at a line that follows a blank one and can't continue the block before it: not
      // indented (list item content, indented code) and not a list marker (the same list, loose).
      if (!blank && b.prevBlank && !/^\s/.test(line) && !LIST.test(line) && !openHtml(text.slice(b.start, b.pos))) {
        if (b.done === prev?.done) b.done = b.done.slice() // never change the array `prev` holds
        b.done.push(text.slice(b.start, b.pos))
        b.start = b.pos
      }
      const f = OPEN.map((r) => r.exec(line)).find(Boolean)
      if (f) b.fence = { ch: f[1][0], len: f[1].length }
      b.prevBlank = blank
    }
    b.pos = nl + 1
  }
  return b
}
