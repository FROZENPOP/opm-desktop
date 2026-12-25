import { useId, useRef, useState } from 'react'
import type { RemoteHostState } from '../../../../shared/ipc'
import { isMac } from '../../platform'
import { errorMessage } from '../../store'
import { useKeepFocus } from './keep-focus'
import { PairedPhones } from './paired-phones'
import { PairingCode } from './pairing-code'
import { useRemote } from './use-remote'
import styles from './remote.module.css'

/** Why nothing listens although remote control is on, and what to do about it. */
function Problem({ state }: { state: Exclude<RemoteHostState, { status: 'on' | 'off' }> }): React.JSX.Element {
  if (state.status === 'no-tailscale')
    return (
      <>
        <div className={styles.cardTitle}>Tailscale isn&apos;t connected on this computer</div>
        <ol className={styles.steps}>
          <li>
            Install{' '}
            <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">
              Tailscale
            </a>{' '}
            on this computer and on your iPhone.
          </li>
          <li>Sign in to the same account on both, and check that both say connected.</li>
        </ol>
        <div className={styles.muted}>The pairing code appears here by itself within 10 seconds after that.</div>
      </>
    )
  if (state.status === 'port-in-use')
    return (
      <>
        <div className={styles.cardTitle}>Another program is in the way</div>
        <div className={styles.muted}>
          It uses port {state.port}, which remote control needs. Quit that program (it may be a second copy of OPM Desktop) or
          restart this computer. OPM Desktop tries again every 10 seconds.
        </div>
      </>
    )
  return (
    <>
      <div className={styles.cardTitle}>Remote control couldn&apos;t start</div>
      <div className={styles.muted}>
        This computer didn&apos;t let it listen on {state.host}, port {state.port}: {state.reason}. OPM Desktop tries again every 10
        seconds. If this stays, disconnect and reconnect Tailscale, or restart this computer.
      </div>
    </>
  )
}

/** Settings > Remote control (ARCHITECTURE.md v13): on or off, what is wrong, pairing, and the paired phones. */
export function RemoteControl(): React.JSX.Element {
  const { info, error: readError, setInfo } = useRemote()
  // What the switch was just set to, until main answers.
  const [turning, setTurning] = useState<boolean>()
  const [error, setError] = useState<string>()
  const section = useRef<HTMLElement>(null)
  const titleId = useId()
  const hintId = useId()
  const available = typeof window.pi.getRemote === 'function' && typeof window.pi.setRemote === 'function'
  const state = info?.state
  const on = turning ?? (state !== undefined && state.status !== 'off')

  useKeepFocus(section)

  const toggle = async (): Promise<void> => {
    if (!info || turning !== undefined || !window.pi.setRemote) return
    setTurning(!on)
    setError(undefined)
    try {
      setInfo(await window.pi.setRemote(!on))
    } catch (e) {
      setError(`Couldn't turn remote control ${on ? 'off' : 'on'}: ${errorMessage(e)}`)
    }
    setTurning(undefined)
  }

  return (
    <section ref={section} tabIndex={-1} aria-labelledby={titleId} className={styles.remote}>
      <div className={styles.top}>
        <div className={styles.topText}>
          <h3 id={titleId} className={styles.title}>
            Remote control
          </h3>
          <div id={hintId} className={styles.muted}>
            Use OPM Desktop from your iPhone, at home or away, through Tailscale.
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={titleId}
          aria-describedby={hintId}
          aria-busy={turning !== undefined || undefined}
          disabled={!available || !info}
          className={styles.switch}
          onClick={() => void toggle()}
        >
          <span className={styles.thumb} />
        </button>
      </div>
      {!available && <div className={styles.error}>Remote control isn&apos;t available in this build.</div>}
      {available && !info && !readError && <div className={styles.muted}>Loading…</div>}
      {(error ?? readError) && (
        <div role="alert" className={styles.error}>
          {error ?? readError}
        </div>
      )}
      {info?.unsaved && (
        <div role="alert" className={styles.error}>
          The last change here works but isn&apos;t saved yet: {info.unsaved}. OPM Desktop keeps trying. If you quit before this message
          goes, the change is undone: a phone you removed would be paired again.
        </div>
      )}
      {on && state?.status === 'on' && <PairingCode key={`${state.host}:${state.port}`} phones={info?.phones ?? []} />}
      {/* No there leaves a rule that blocks the phone even where Tailscale allows it, and the app can't see it. */}
      {on && state?.status === 'on' && !isMac && (
        <p className={styles.note}>
          If Windows asks about network access, choose Allow. If your phone can&apos;t connect, allow OPM Desktop in Windows Security,
          under Firewall &amp; network protection.
        </p>
      )}
      {on && state && state.status !== 'on' && state.status !== 'off' && (
        <div role="status" className={styles.card}>
          <div className={styles.cardText}>
            <Problem state={state} />
          </div>
        </div>
      )}
      {info && (on || info.phones.length > 0) && <PairedPhones phones={info.phones} />}
      <p className={styles.note}>
        A paired phone can do what you can do here, including approving commands. While this is on, your computer won&apos;t go to sleep on
        its own, but closing a laptop&apos;s lid still puts it to sleep.
      </p>
    </section>
  )
}
