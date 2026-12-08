import { useEffect, useState } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { ROW_CAP } from './diff-model'
import { highlight, type Token } from './highlight'
import styles from './diff-pane.module.css'

type Loaded = { text: string; tokens?: Token[][] } | { error: string }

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
        setFile(r)
        if ('error' in r) return
        const tokens = await highlight(path, r.text).catch(() => undefined)
        if (live && tokens) setFile({ text: r.text, tokens })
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
