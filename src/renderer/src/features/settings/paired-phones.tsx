import { useEffect, useId, useRef, useState } from 'react'
import type { RemotePhoneInfo } from '../../../../shared/ipc'
import { errorMessage } from '../../store'
import { ago } from './ago'
import styles from './remote.module.css'

const lastSeen = (p: RemotePhoneInfo, now: number): string =>
  p.connected ? 'Connected now' : p.lastConnected ? `Last connected ${ago(p.lastConnected, now)}` : `Paired ${ago(p.pairedAt, now)}, not connected yet`

/** The paired phones, each with Remove, which asks first. */
export function PairedPhones({ phones }: { phones: RemotePhoneInfo[] }): React.JSX.Element {
  const [asking, setAsking] = useState<string>()
  const [error, setError] = useState<string>()
  const [now, setNow] = useState(Date.now)
  const heading = useRef<HTMLHeadingElement>(null)
  const removeButtons = useRef(new Map<string, HTMLButtonElement>())
  const headingId = useId()
  // The button to focus once the question is gone.
  const back = useRef<string>(undefined)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (asking === undefined && back.current !== undefined) removeButtons.current.get(back.current)?.focus()
    back.current = asking
  }, [asking])

  const remove = async (p: RemotePhoneInfo): Promise<void> => {
    setError(undefined)
    setAsking(undefined)
    back.current = undefined
    heading.current?.focus() // the row is about to go
    try {
      await window.pi.removeRemotePhone?.(p.id)
    } catch (e) {
      setError(`Couldn't remove ${p.name}: ${errorMessage(e)}`)
    }
  }

  return (
    <section aria-labelledby={headingId}>
      <h4 ref={heading} id={headingId} tabIndex={-1} className={styles.subheading}>
        Paired phones
      </h4>
      {phones.length === 0 && <p className={styles.muted}>No phones yet.</p>}
      <ul className={styles.phones}>
        {phones.map((p) => (
          <li key={p.id} className={styles.phone}>
            {asking === p.id ? (
              <div
                role="alertdialog"
                aria-label={`Remove ${p.name}?`}
                className={styles.confirm}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  e.preventDefault()
                  e.stopPropagation() // closes the question, not Settings
                  setAsking(undefined)
                }}
              >
                <p>
                  Remove <bdi>{p.name}</bdi>? It can&apos;t control OPM Desktop again until you pair it again.
                </p>
                <div className={styles.buttons}>
                  <button type="button" className={`${styles.button} ${styles.danger}`} onClick={() => void remove(p)}>
                    Remove
                  </button>
                  <button type="button" className={styles.button} autoFocus onClick={() => setAsking(undefined)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className={styles.phoneText}>
                  <div className={styles.phoneName}>
                    <bdi>{p.name}</bdi>
                  </div>
                  <div className={styles.muted}>{lastSeen(p, now)}</div>
                </div>
                <button
                  ref={(el) => {
                    if (el) removeButtons.current.set(p.id, el)
                    else removeButtons.current.delete(p.id)
                  }}
                  type="button"
                  className={`${styles.button} ${styles.danger}`}
                  aria-label={`Remove ${p.name}`}
                  onClick={() => setAsking(p.id)}
                >
                  Remove
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  )
}
