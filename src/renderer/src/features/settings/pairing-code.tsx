import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemotePairingCode, RemotePhoneInfo } from '../../../../shared/ipc'
import { errorMessage } from '../../store'
import { useKeepFocus } from './keep-focus'
import { QrCode } from './qr-code'
import styles from './remote.module.css'

/** A code is replaced this long before it runs out, so the one on screen always works. */
export const RENEW_MS = 5000
/** After Allow, main saves the phone and then reports it; a new code waits this long for that. */
export const SETTLE_MS = 1500

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

type View =
  | { is: 'loading' }
  | { is: 'code'; code: RemotePairingCode }
  /** A phone used the code; the Allow dialog is up, or main is saving the phone. */
  | { is: 'asking' }
  | { is: 'paired'; phone: string }
  | { is: 'failed'; error: string }

/**
 * The pairing code while remote control listens. Mounting asks main for one; it is renewed before it runs out, and
 * goes when a phone pairs or this unmounts (another section, Settings closed, remote control off).
 */
export function PairingCode({ phones }: { phones: RemotePhoneInfo[] }): React.JSX.Element {
  const [view, setView] = useState<View>({ is: 'loading' })
  const [now, setNow] = useState(Date.now)
  const [copied, setCopied] = useState<string>()
  const latest = useRef(0)
  const known = useRef(new Set(phones.map((p) => p.id)))
  const card = useRef<HTMLDivElement>(null)
  useKeepFocus(card)

  // Reads only refs and state setters. The answer to an older call, or one after a phone asked or paired, is dropped.
  const renew = useCallback(async (): Promise<void> => {
    const n = ++latest.current
    let next: View
    try {
      if (!window.pi.remotePairingCode) throw new Error("Pairing isn't available in this build.")
      next = { is: 'code', code: await window.pi.remotePairingCode() }
    } catch (e) {
      next = { is: 'failed', error: errorMessage(e) }
    }
    if (n !== latest.current) return
    setCopied(undefined)
    setNow(Date.now())
    setView(next)
  }, [])

  useEffect(() => {
    void Promise.resolve().then(renew)
    const dropAnswer = (): void => void latest.current++
    const show = (v: View): void => {
      dropAnswer()
      setView(v)
    }
    const asking = new Set<string>()
    let settle: ReturnType<typeof setTimeout> | undefined
    const offs = [
      window.pi.onRemotePairRequest?.(({ id }) => {
        asking.add(id)
        clearTimeout(settle)
        show({ is: 'asking' })
      }),
      // Denied, timed out or gone: the code was used up, so there is a new one. Allowed: the phone shows up below.
      window.pi.onRemotePairEnded?.((id) => {
        if (asking.delete(id) && !asking.size) settle = setTimeout(() => void renew(), SETTLE_MS)
      }),
      window.pi.onRemote?.((info) => {
        const added = info.phones.find((p) => !known.current.has(p.id))
        known.current = new Set(info.phones.map((p) => p.id))
        if (!added) return
        clearTimeout(settle)
        show({ is: 'paired', phone: added.name })
      })
    ]
    return () => {
      dropAnswer()
      clearTimeout(settle)
      for (const off of offs) off?.()
    }
  }, [renew])

  // The countdown, and the renewal. By the clock, not a long timer: the computer may have slept meanwhile.
  const expiresAt = view.is === 'code' ? view.code.expiresAt : undefined
  useEffect(() => {
    if (expiresAt === undefined) return
    let renewing = false
    const t = setInterval(() => {
      setNow(Date.now())
      if (renewing || Date.now() < expiresAt - RENEW_MS) return
      renewing = true
      void renew()
    }, 1000)
    return () => clearInterval(t)
  }, [expiresAt, renew])

  const copy = async (text: string): Promise<void> => {
    try {
      if (!window.pi.copyText) throw new Error("copying isn't available in this build")
      await window.pi.copyText(text)
      setCopied('Copied. Paste it in the iPhone app.')
    } catch (e) {
      setCopied(`Couldn't copy: ${errorMessage(e)}`)
    }
  }

  const button = (label: string, run: () => void): React.JSX.Element => (
    <button type="button" className={styles.button} onClick={run}>
      {label}
    </button>
  )

  if (view.is === 'code') {
    const { qr, expiresAt } = view.code
    return (
      <div ref={card} tabIndex={-1} className={styles.card}>
        <QrCode text={qr} label="Pairing code" />
        <div className={styles.cardText}>
          <div className={styles.cardTitle}>Scan this with the iPhone app</div>
          <div className={styles.muted}>
            Works once and expires in {clock(expiresAt - now)}. You&apos;ll be asked to allow the phone here.
          </div>
          <div className={styles.buttons}>
            {button('New code', () => void renew())}
            {button('Copy code', () => void copy(qr))}
          </div>
          <div role="status" className={styles.muted}>
            {copied}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div ref={card} tabIndex={-1} className={styles.card}>
      <div className={styles.cardText}>
        {view.is === 'loading' && <div className={styles.muted}>Making a pairing code…</div>}
        {view.is === 'asking' && <div className={styles.muted}>A phone used the code and waits for your answer.</div>}
        {view.is === 'paired' && (
          <>
            <div role="status" className={styles.cardTitle}>
              <bdi>{view.phone}</bdi> is paired
            </div>
            <div>{button('Pair another phone', () => void renew())}</div>
          </>
        )}
        {view.is === 'failed' && (
          <>
            <div role="alert" className={styles.error}>
              Couldn&apos;t make a pairing code: {view.error}
            </div>
            <div>{button('Try again', () => void renew())}</div>
          </>
        )}
      </div>
    </div>
  )
}
