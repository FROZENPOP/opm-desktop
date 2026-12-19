import { useEffect, useState } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { ROW_CAP } from './diff-model'
import { HIGHLIGHT_LIMIT, highlightFile, type Token } from '../../lib/highlight'
import styles from './diff-pane.module.css'

type Loaded = { text: string; tokens?: Token[][]; note?: string } | { error: string }

/** The file as it is on disk now, with line numbers and highlighting by extension. */
export function FileView({ sessionKey, path }: { sessionKey: SessionKey; path: string }): React.JSX.Element {
  const [file, setFile] = useState<Loaded | undefined>()
  const [all, setAll] = useState(false)

  useEffect(() => {
    let live = true
    window.pi
      .readFile(sessionKey, path)
      .catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
      .then(async (r) => {
        if (!live) return
        if ('error' in r) return setFile(r)
        if (r.text.length > HIGHLIGHT_LIMIT) return setFile({ text: r.text, note: 'Shown without highlighting: the file is too large.' })
        setFile(r)
        try {
          const tokens = await highlightFile(path, r.text)
          if (live && tokens) setFile({ text: r.text, tokens })
        } catch {
          if (live) setFile({ text: r.text, note: 'Shown without highlighting: the highlighter failed.' })
        }
      })
    return () => {
      live = false
    }
  }, [sessionKey, path])

  if (!file) return <p className={styles.message}>Loading…</p>
  if ('error' in file) return <p className={styles.error} role="alert">{file.error}</p>
  const lines = file.text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  const shown = all ? lines : lines.slice(0, ROW_CAP)
  return (
    <>
      {file.note && <p className={styles.cap}>{file.note}</p>}
      <table className={styles.code} aria-label="File">
        <tbody>
          {shown.map((line, i) => (
            <tr key={i}>
              <td className={styles.num}>{i + 1}</td>
              <td className={styles.text}>
                {file.tokens?.[i]
                  ? file.tokens[i].map((t, j) => (
                      <span key={j} style={t.style}>
                        {t.content}
                      </span>
                    ))
                  : line}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length < lines.length && (
        <p className={styles.cap}>
          Showing {ROW_CAP.toLocaleString()} of {lines.length.toLocaleString()} lines.{' '}
          <button className={styles.more} onClick={() => setAll(true)}>
            Show all
          </button>
        </p>
      )}
    </>
  )
}
