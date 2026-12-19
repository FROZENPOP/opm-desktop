import { useEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { findRanges, matchPositions, nearest, type MatchPosition, type Matches } from './find-matches'
import styles from './find-bar.module.css'

/** While text changes under an open bar, search again at most this often (ms): four times a second. */
export const REFRESH_MS = 250

interface Found {
  ranges: Matches
  positions: MatchPosition[]
  index: number
}
const NONE: Found = { ranges: Object.assign([], { more: false }), positions: [], index: 0 }

const highlights = (): HighlightRegistry | undefined => (typeof CSS !== 'undefined' ? CSS.highlights : undefined)

/** The first match not above the top of the view, or the first match: a binary search, as matches are in order. */
function firstInView(ranges: Range[], scroller: HTMLElement | null): number {
  if (!scroller || !ranges.length) return 0
  const top = scroller.getBoundingClientRect().top
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid].getBoundingClientRect().bottom >= top) hi = mid
    else lo = mid + 1
  }
  return lo === ranges.length ? 0 : lo
}

/**
 * Ctrl+F's bar over the conversation. It searches the text under `root` and marks matches with the CSS Custom
 * Highlight API (the DOM is never changed). Mounted only while open: closed, it costs nothing.
 */
export function FindBar({
  root,
  scroller,
  focusRequest,
  onLeave,
  onClose
}: {
  root: RefObject<HTMLElement | null>
  scroller: RefObject<HTMLElement | null>
  /** Changes on every Ctrl+F: focus the field and select its text. */
  focusRequest: number
  /** Stop following new content (a match is being shown). */
  onLeave: () => void
  onClose: () => void
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found>(NONE)
  // The current match by where it is in the text, not by a Range: a delta or a new highlight rewrites the nodes.
  const current = useRef<MatchPosition | undefined>(undefined)
  useEffect(() => {
    current.current = found.positions[found.index]
  }, [found])
  const at = (ranges: Matches, index: (positions: MatchPosition[]) => number): Found => {
    const positions = root.current ? matchPositions(root.current, ranges) : []
    return { ranges, positions, index: index(positions) }
  }

  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focusRequest])

  /** Scroll a match into view if it isn't, a third of the way down. */
  const reveal = (r: Range | undefined): void => {
    const s = scroller.current
    if (!r || !s) return
    const rect = r.getBoundingClientRect()
    const box = s.getBoundingClientRect()
    if (rect.top >= box.top && rect.bottom <= box.bottom) return
    onLeave()
    s.scrollBy({ top: rect.top - box.top - box.height / 3 })
  }

  const search = (q: string): void => {
    setQuery(q)
    const ranges = root.current ? findRanges(root.current, q) : NONE.ranges
    const next = at(ranges, () => firstInView(ranges, scroller.current))
    setFound(next)
    reveal(ranges[next.index])
  }

  const move = (step: 1 | -1): void => {
    const n = found.ranges.length
    if (!n) return
    const index = (found.index + step + n) % n
    setFound({ ...found, index })
    onLeave()
    reveal(found.ranges[index])
  }

  // New text (a streaming reply, a row expanding): search again, keeping the same current match, throttled.
  useEffect(() => {
    const el = root.current
    if (!query || !el) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let last = Date.now()
    const refresh = (): void => {
      timer = undefined
      last = Date.now()
      const ranges = findRanges(el, query)
      const positions = matchPositions(el, ranges)
      setFound({ ranges, positions, index: nearest(positions, current.current) })
    }
    const mo = new MutationObserver(() => {
      timer ??= setTimeout(refresh, Math.max(0, last + REFRESH_MS - Date.now()))
    })
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    return () => {
      mo.disconnect()
      clearTimeout(timer)
    }
  }, [query, root])

  useEffect(() => {
    const reg = highlights()
    if (!reg || !found.ranges.length) return
    // One by one: spreading thousands of ranges into the constructor overflows the stack.
    const all = new Highlight()
    for (const r of found.ranges) all.add(r)
    reg.set('find-match', all)
    const cur = new Highlight(found.ranges[found.index])
    cur.priority = 1
    reg.set('find-current', cur)
    return () => {
      reg.delete('find-match')
      reg.delete('find-current')
    }
  }, [found])

  const close = (): void => {
    onClose()
    document.querySelector<HTMLElement>('textarea[aria-label="Message"]')?.focus()
  }

  const n = found.ranges.length
  return (
    <div
      className={styles.bar}
      role="search"
      aria-label="Find in conversation"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        // Never to the window, where chat stops a run on Esc; mid-composition it only cancels the composition.
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        e.preventDefault()
        close()
      }}
    >
      <input
        ref={input}
        className={styles.field}
        type="text"
        aria-label="Find"
        placeholder="Find"
        spellCheck={false}
        value={query}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          move(e.shiftKey ? -1 : 1)
        }}
      />
      <span className={styles.count} role="status" aria-live="polite">
        {query ? (n ? `${found.index + 1} of ${n.toLocaleString('en-US')}${found.ranges.more ? '+' : ''}` : 'No matches') : ''}
      </span>
      <button type="button" className={styles.icon} aria-label="Previous match" disabled={!n} onClick={() => move(-1)}>
        <ChevronUp size={14} aria-hidden />
      </button>
      <button type="button" className={styles.icon} aria-label="Next match" disabled={!n} onClick={() => move(1)}>
        <ChevronDown size={14} aria-hidden />
      </button>
      <button type="button" className={styles.icon} aria-label="Close find" onClick={close}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}
