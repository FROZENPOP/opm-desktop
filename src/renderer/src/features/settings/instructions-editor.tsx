import { useCallback, useEffect, useId, useRef, useState } from 'react'
import styles from './settings.module.css'

const SAVE_AFTER_MS = 500

/** The reason without Electron's "Error invoking remote method '…': Error: " prefix. */
const message = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

type Status = { saving: true } | { saved: true } | { error: string } | undefined

/**
 * The Instructions row: Pi's global instructions file, edited in place. Saves 500 ms after typing stops, on blur and
 * when Settings closes (unmount). A failed save keeps the text in the box and shows why.
 */
export function InstructionsEditor({ autoFocus = false }: { autoFocus?: boolean }): React.JSX.Element {
  const [text, setText] = useState('')
  const [path, setPath] = useState<string>()
  const [status, setStatus] = useState<Status>()
  const textRef = useRef(text)
  /** Nothing is saved until the file's text has loaded, so a failed read never overwrites it. */
  const loadedRef = useRef(false)
  /** The text main has or is being sent; null after a failed save, so the next trigger tries again. */
  const sent = useRef<string | null>(null)
  const latest = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const labelId = useId()
  const hintId = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  const available = typeof window.pi.getInstructions === 'function' && typeof window.pi.setInstructions === 'function'

  // Reads only refs and state setters, so one function serves every render, the timer and the unmount flush.
  const save = useCallback((t: string): void => {
    clearTimeout(timer.current)
    if (!loadedRef.current || t === sent.current || !window.pi.setInstructions) return
    sent.current = t
    const n = ++latest.current
    setStatus({ saving: true })
    window.pi.setInstructions(t).then(
      () => n === latest.current && setStatus({ saved: true }),
      (e: unknown) => {
        if (sent.current === t) sent.current = null
        if (n === latest.current) setStatus({ error: message(e) })
      }
    )
  }, [])

  useEffect(() => {
    if (!window.pi.getInstructions) return
    let live = true
    window.pi.getInstructions().then(
      (r) => {
        if (!live) return
        setPath(r.path)
        setText((textRef.current = r.text))
        sent.current = r.text
        loadedRef.current = true
      },
      (e: unknown) => live && setStatus({ error: `Couldn't read the instructions: ${message(e)}` })
    )
    return () => {
      live = false
      save(textRef.current) // Settings is closing
    }
  }, [save])

  const change = (t: string): void => {
    setText((textRef.current = t))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => save(textRef.current), SAVE_AFTER_MS)
  }

  const load = async (): Promise<void> => {
    try {
      const t = await window.pi.loadInstructionsFile?.()
      if (t === null || t === undefined) return // cancelled
      setText((textRef.current = t))
      save(t)
    } catch (e) {
      setStatus({ error: message(e) })
    }
  }

  const loaded = path !== undefined
  // Once enabled (the text has loaded), so the focus lands; the caret goes to the end.
  useEffect(() => {
    if (!autoFocus || !loaded || !box.current) return
    box.current.focus()
    box.current.setSelectionRange(box.current.value.length, box.current.value.length)
  }, [autoFocus, loaded])
  return (
    <div className={`${styles.row} ${styles.stacked}`}>
      <div className={styles.rowText}>
        <div id={labelId} className={styles.rowLabel}>
          Instructions
        </div>
        <div id={hintId} className={styles.hint}>
          Pi follows these in every folder, like an AGENTS.md or CLAUDE.md. Sessions started after a change use it.
        </div>
        {!available && <div className={styles.error}>Instructions aren&apos;t available in this build.</div>}
      </div>
      <textarea
        ref={box}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        className={styles.instructions}
        rows={12}
        spellCheck={false}
        disabled={!loaded}
        value={text}
        onChange={(e) => change(e.target.value)}
        onBlur={() => save(textRef.current)}
      />
      <div className={styles.instructionsFooter}>
        <div className={styles.path}>{path}</div>
        <div role="status" className={styles.status}>
          {status && 'saving' in status && 'Saving…'}
          {status && 'saved' in status && 'Saved'}
        </div>
        <button type="button" className={styles.loadButton} disabled={!loaded} onClick={() => void load()}>
          Load from file…
        </button>
      </div>
      {status && 'error' in status && (
        <div role="alert" className={styles.error}>
          {status.error}
        </div>
      )}
    </div>
  )
}
