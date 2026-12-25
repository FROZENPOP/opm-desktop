import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { RemotePairRequest } from '../../../../shared/ipc'
import { errorMessage } from '../../store'
import styles from './pair-request-dialog.module.css'

/** The dialog comes up unasked: a click or key press already on its way when it appears chooses nothing. */
export const ARM_MS = 700
/** Enter or Space chooses Allow only this long after any other key: typing that goes on under the dialog can't. */
export const QUIET_MS = 500

/** One phone's request. Deny has the focus; Esc denies. Only the buttons answer it, and only main's word ends it. */
export function PairRequestDialog({ request, waiting }: { request: RemotePairRequest; waiting: number }): React.JSX.Element {
  const [opener] = useState(() => document.activeElement)
  const [armed, setArmed] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string>()
  const dialog = useRef<HTMLDivElement>(null)
  const deny = useRef<HTMLButtonElement>(null)
  /** When a key other than Enter and Space was last pressed. */
  const typed = useRef(0)
  const titleId = useId()
  const textId = useId()

  useEffect(() => {
    deny.current?.focus()
    const t = setTimeout(() => setArmed(true), ARM_MS)
    // Whatever takes the focus meanwhile (an approval card appearing underneath) doesn't keep it.
    const hold = (e: FocusEvent): void => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target)) deny.current?.focus()
    }
    document.addEventListener('focusin', hold)
    return () => {
      clearTimeout(t)
      document.removeEventListener('focusin', hold)
      // The button behind it may be gone by now (the code was used up): then to the modal it was in.
      const back = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : document.querySelector<HTMLElement>('[aria-modal="true"]')
      back?.focus()
    }
  }, [opener])

  const answer = async (allow: boolean): Promise<void> => {
    if (sent) return
    setSent(true)
    setError(undefined)
    try {
      await window.pi.answerRemotePair?.(request.id, allow)
    } catch (e) {
      setSent(false)
      setError(`Couldn't send your answer: ${errorMessage(e)}`)
    }
  }

  // Keys stay in the dialog: the shell's shortcuts, chat's Esc (stop the run) and Settings don't see them.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    e.stopPropagation()
    const press = e.key === 'Enter' || e.key === ' '
    const allowing = !deny.current?.contains(e.target as Node)
    if (press) {
      if (!armed || e.repeat || (allowing && Date.now() - typed.current < QUIET_MS)) e.preventDefault()
      return
    }
    typed.current = Date.now()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (armed && !e.repeat) void answer(false)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const all = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
      const at = all.indexOf(document.activeElement as HTMLElement)
      all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus()
    }
  }

  return (
    // Focusable, so that a click on nothing (or on Allow while it is off) lands here and `hold` gives the focus back
    // to Deny. Without it the focus falls to the page, and the next keys go to the app behind.
    <div className={styles.backdrop} tabIndex={-1}>
      <div
        ref={dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        className={styles.dialog}
        onKeyDown={onKeyDown}
        // Space presses a button when it is let go: the press that was refused, or began elsewhere, must not.
        onKeyUp={(e) => {
          e.stopPropagation()
          if (e.key === ' ' && (!armed || (!deny.current?.contains(e.target as Node) && Date.now() - typed.current < QUIET_MS))) e.preventDefault()
        }}
      >
        <h2 id={titleId} className={styles.title}>
          Allow <bdi>{request.phone}</bdi> to control OPM Desktop?
        </h2>
        <p id={textId} className={styles.text}>
          It could do what you can do here, including approving commands. Allow it only if you just scanned the pairing code with this
          phone.
        </p>
        {waiting > 0 && (
          <p className={styles.text}>{waiting === 1 ? 'Another phone is waiting too.' : `${waiting} other phones are waiting too.`}</p>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.buttons}>
          <button type="button" className={styles.button} disabled={!armed} onClick={() => void answer(true)}>
            Allow
          </button>
          <button ref={deny} type="button" className={`${styles.button} ${styles.default}`} onClick={() => void answer(false)}>
            Deny
          </button>
        </div>
      </div>
    </div>
  )
}
