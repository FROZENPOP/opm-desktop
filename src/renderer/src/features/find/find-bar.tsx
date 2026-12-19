import { useEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { findRanges, sameMatch } from './find-matches'
import styles from './find-bar.module.css'

/** While text changes under an open bar, search again at most this often (ms): four times a second. */
export const REFRESH_MS = 250

interface Found {
  ranges: Range[]
  index: number
}
const NONE: Found = { ranges: [], index: 0 }

const highlights = (): HighlightRegistry | undefined => (typeof CSS !== 'undefined' ? CSS.highlights : undefined)

/** The first match not above the top of the view, or the first match. */
function firstInView(ranges: Range[], scroller: HTMLElement | null): number {
  if (!scroller) return 0
  const top = scroller.getBoundingClientRect().top
  const i = ranges.findIndex((r) => r.getBoundingClientRect().bottom >= top)
  return i === -1 ? 0 : i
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
  const current = useRef<Range | undefined>(undefined)
  useEffect(() => {
    current.current = found.ranges[found.index]
  }, [found])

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
    const ranges = root.current ? findRanges(root.current, q) : []
    const index = firstInView(ranges, scroller.current)
    setFound({ ranges, index })
    reveal(ranges[index])
  }

  const move = (step: 1 | -1): void => {
    const n = found.ranges.length
    if (!n) return
    const index = (found.index + step + n) % n
    setFound({ ranges: found.ranges, index })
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
      setFound({ ranges, index: sameMatch(ranges, current.current) })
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
    reg.set('find-match', new Highlight(...found.ranges))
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
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault() // chat stops a run on any un-prevented window Esc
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
        {query ? (n ? `${found.index + 1} of ${n}` : 'No matches') : ''}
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
