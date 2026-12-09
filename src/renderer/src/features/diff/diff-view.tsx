import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { collapse, ROW_CAP, type DiffLine } from './diff-model'
import styles from './diff-pane.module.css'

const SIGN = { add: '+', del: '-', ctx: ' ' } as const
const SPOKEN = { add: 'Added', del: 'Removed', ctx: '' } as const

/** Rows mounted beyond the visible ones, above and below. */
const OVERSCAN = 40
/** Rows mounted before the first measure (and in tests without layout, all of them). */
const FIRST = 100

/**
 * The [start, end) rows of `table` to mount: those visible in its scrolling parent, plus OVERSCAN. Laying out all
 * 2,000 rows took most of the 5,000-line write's click; mounting only these keeps it short. Rows are assumed to be
 * as tall as the first data row; without layout (jsdom) every row is mounted.
 */
// ponytail: one height for every row (fold rows are ~4 px taller), so the spacers can be off by a few px per fold.
function useVisibleRows(table: RefObject<HTMLTableElement | null>, count: number): { start: number; end: number; rowHeight: number } {
  const [win, setWin] = useState({ start: 0, end: Math.min(count, FIRST), rowHeight: 0 })
  useLayoutEffect(() => {
    const el = table.current
    const scroller = el?.parentElement
    if (!el || !scroller) return
    let rowHeight = 0
    const update = (): void => {
      rowHeight ||= el.querySelector('tr[data-kind]')?.getBoundingClientRect().height ?? 0
      if (!rowHeight) return setWin({ start: 0, end: count, rowHeight: 0 })
      const top = scroller.getBoundingClientRect().top - el.getBoundingClientRect().top // table px scrolled past
      const start = Math.max(0, Math.min(count, Math.floor(top / rowHeight) - OVERSCAN))
      const end = Math.max(start, Math.min(count, Math.ceil((top + scroller.clientHeight) / rowHeight) + OVERSCAN))
      setWin((w) => (w.start === start && w.end === end && w.rowHeight === rowHeight ? w : { start, end, rowHeight }))
    }
    update()
    scroller.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    ro?.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', update)
      ro?.disconnect()
    }
  }, [table, count])
  return win
}

/** A unified diff: old and new line numbers, +/- gutter, unchanged runs folded to 3 lines with expanders. */
// memo: the pane re-renders on every streamed delta; the lines keep their identity (changeOf is memoised per run).
export const DiffView = memo(function DiffView({ lines }: { lines: DiffLine[] }): React.JSX.Element {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())
  const [all, setAll] = useState(false)
  const rows = useMemo(() => collapse(lines, expanded), [lines, expanded])
  const shown = all ? rows : rows.slice(0, ROW_CAP)
  const table = useRef<HTMLTableElement>(null)
  const { start, end, rowHeight } = useVisibleRows(table, shown.length)
  const spacer = (n: number, key: string): React.ReactNode =>
    n > 0 && (
      <tr key={key} aria-hidden="true">
        <td colSpan={4} style={{ height: n * rowHeight, padding: 0 }} />
      </tr>
    )

  if (lines.length === 0) return <p className={styles.message}>No changes.</p>
  return (
    <>
      <table ref={table} className={styles.code} aria-label="Diff" aria-rowcount={shown.length}>
        <tbody>
          {spacer(start, 'above')}
          {shown.slice(start, end).map((r, n) => {
            const i = start + n
            if (r.kind === 'fold') {
              const n = r.hidden.length
              return (
                <tr key={`f${r.at}`} className={styles.fold} aria-rowindex={i + 1}>
                  <td colSpan={4}>
                    <button className={styles.more} onClick={() => setExpanded((s) => new Set(s).add(r.at))}>
                      Show {n} more {n === 1 ? 'line' : 'lines'}
                    </button>
                  </td>
                </tr>
              )
            }
            if (r.kind === 'gap') {
              return (
                <tr key={i} className={styles.gap} aria-rowindex={i + 1}>
                  <td colSpan={4}>
                    <span aria-hidden="true">⋯</span>
                    <span className={styles.srOnly}>Unchanged lines not shown</span>
                  </td>
                </tr>
              )
            }
            return (
              <tr key={i} className={r.kind === 'ctx' ? undefined : styles[r.kind]} data-kind={r.kind} aria-rowindex={i + 1}>
                <td className={styles.num}>{r.old ?? ''}</td>
                <td className={styles.num}>{r.new ?? ''}</td>
                <td className={styles.sign}>
                  <span aria-hidden="true">{SIGN[r.kind]}</span>
                  {SPOKEN[r.kind] && <span className={styles.srOnly}>{SPOKEN[r.kind]}: </span>}
                </td>
                <td className={styles.text}>{r.text}</td>
              </tr>
            )
          })}
          {spacer(shown.length - end, 'below')}
        </tbody>
      </table>
      {shown.length < rows.length && (
        <p className={styles.cap}>
          Showing {ROW_CAP.toLocaleString()} of {rows.length.toLocaleString()} lines.{' '}
          <button className={styles.more} onClick={() => setAll(true)}>
            Show all
          </button>
        </p>
      )}
    </>
  )
})
