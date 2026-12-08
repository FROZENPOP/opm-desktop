import { useMemo, useState } from 'react'
import { collapse, ROW_CAP, type DiffLine } from './diff-model'
import styles from './diff-pane.module.css'

const SIGN = { add: '+', del: '-', ctx: ' ' } as const
const SPOKEN = { add: 'Added', del: 'Removed', ctx: '' } as const

/** A unified diff: old and new line numbers, +/- gutter, unchanged runs folded to 3 lines with expanders. */
export function DiffView({ lines }: { lines: DiffLine[] }): React.JSX.Element {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())
  const [all, setAll] = useState(false)
  const rows = useMemo(() => collapse(lines, expanded), [lines, expanded])
  const shown = all ? rows : rows.slice(0, ROW_CAP)

  if (lines.length === 0) return <p className={styles.message}>No changes.</p>
  return (
    <>
      <table className={styles.code} aria-label="Diff">
        <tbody>
          {shown.map((r, i) => {
            if (r.kind === 'fold') {
              const n = r.hidden.length
              return (
                <tr key={`f${r.at}`} className={styles.fold}>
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
                <tr key={i} className={styles.gap}>
                  <td colSpan={4}>
                    <span aria-hidden="true">⋯</span>
                    <span className={styles.srOnly}>Unchanged lines not shown</span>
                  </td>
                </tr>
              )
            }
            return (
              <tr key={i} className={r.kind === 'ctx' ? undefined : styles[r.kind]} data-kind={r.kind}>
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
}
