import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'
import type { ThemeMode } from '../../../../shared/ipc'
import { isMac } from '../../platform'
import styles from './settings.module.css'

const MODES = [
  { mode: 'system', label: 'System', Icon: Monitor },
  { mode: 'light', label: 'Light', Icon: Sun },
  { mode: 'dark', label: 'Dark', Icon: Moon }
] as const

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The Theme row: a radiogroup System / Light / Dark that applies at once (main persists it). */
export function ThemeChoice(): React.JSX.Element {
  const [mode, setMode] = useState<ThemeMode>()
  const [error, setError] = useState<string>()
  const radios = useRef<(HTMLButtonElement | null)[]>([])
  const labelId = useId()
  const hintId = useId()
  const available = typeof window.pi.getTheme === 'function' && typeof window.pi.setTheme === 'function'

  useEffect(() => {
    if (!window.pi.getTheme) return
    let live = true
    window.pi.getTheme().then(
      (m) => live && setMode((picked) => picked ?? m), // a pick made while this was loading wins
      (e: unknown) => live && setError(`Couldn't read the theme: ${message(e)}`)
    )
    return () => {
      live = false
    }
  }, [])

  const pick = (next: ThemeMode): void => {
    if (next === mode) return
    setMode(next)
    setError(undefined)
    window.pi.setTheme?.(next).catch((e: unknown) => setError(message(e)))
  }

  // Arrows move and select, wrapping; Home and End jump to the ends.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const at = MODES.findIndex((m) => m.mode === mode)
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    let to: number | undefined
    if (step !== undefined) to = (Math.max(at, 0) + step + MODES.length) % MODES.length
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = MODES.length - 1
    if (to === undefined) return
    e.preventDefault()
    pick(MODES[to].mode)
    radios.current[to]?.focus()
  }

  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <div id={labelId} className={styles.rowLabel}>
          Theme
        </div>
        <div id={hintId} className={styles.hint}>
          System follows {isMac ? 'macOS' : 'Windows'}
        </div>
        {!available && <div className={styles.error}>Theme settings aren&apos;t available in this build.</div>}
        {error && (
          <div role="alert" className={styles.error}>
            {error}
          </div>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label="Theme"
        aria-describedby={hintId}
        className={styles.segmented}
        onKeyDown={onKeyDown}
      >
        {MODES.map(({ mode: m, label, Icon }, i) => (
          <button
            key={m}
            ref={(el) => {
              radios.current[i] = el
            }}
            type="button"
            role="radio"
            aria-checked={mode === m}
            // Roving focus: the checked one is the Tab stop (the first while the stored mode loads).
            tabIndex={mode === m || (mode === undefined && i === 0) ? 0 : -1}
            disabled={!available}
            className={styles.segment}
            onClick={() => pick(m)}
          >
            <Icon size={14} aria-hidden />
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}
