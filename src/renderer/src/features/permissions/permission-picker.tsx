import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, ShieldCheck } from 'lucide-react'
import { usePiStore } from '../../store'
import { sendLevel } from './api'
import { LEVELS, saveLevel, savedLevel, type Level } from './level'
import styles from './permission-picker.module.css'

/** The permission level, beside the model and thinking pickers. Click/Enter/Space/ArrowDown opens, arrows move, Enter picks, Esc closes. */
export function PermissionPicker(): React.JSX.Element {
  const [level, setLevel] = useState<Level>(savedLevel)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [error, setError] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const current = LEVELS.find((l) => l.id === level) ?? LEVELS[1]

  const show = (): void => {
    setActive(LEVELS.findIndex((l) => l.id === level))
    setOpen(true)
  }
  const close = (): void => {
    setOpen(false)
    button.current?.focus()
  }
  const choose = async (next: Level): Promise<void> => {
    close()
    setLevel(next)
    saveLevel(next)
    setError(undefined)
    // The level is app-wide: every open session gets it, not only the active one.
    const keys = Object.values(usePiStore.getState().sessions)
      .filter((s) => s.status !== 'exited')
      .map((s) => s.key)
    const errors = await Promise.all(
      keys.map(async (k) => {
        try {
          const r = await sendLevel(k, next)
          return r.ok ? undefined : r.error
        } catch (e) {
          return e instanceof Error ? e.message : String(e)
        }
      })
    )
    const failed = errors.filter((e) => e !== undefined)
    if (failed.length) {
      const where = keys.length > 1 ? ` in ${failed.length} of ${keys.length} sessions` : ''
      setError(`Couldn't set permissions to ${next}${where}: ${failed[0]}`)
    }
  }

  useEffect(() => {
    if (!open) return
    list.current?.focus()
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const onKey = (e: KeyboardEvent): void => {
    const last = LEVELS.length - 1
    const moves: Record<string, number> = { ArrowDown: Math.min(last, active + 1), ArrowUp: Math.max(0, active - 1), Home: 0, End: last }
    if (e.key in moves) setActive(moves[e.key])
    else if (e.key === 'Enter' || e.key === ' ') void choose(LEVELS[active].id)
    else if (e.key === 'Escape') close()
    else if (e.key === 'Tab') return setOpen(false)
    else return
    e.preventDefault()
    e.stopPropagation() // Esc here closes the menu; it must not also stop a run
  }

  const optionId = (i: number): string => `${id}-o${i}`
  return (
    <div ref={root} className={styles.root}>
      <button
        ref={button}
        type="button"
        className={styles.button}
        aria-label={`Permissions: ${current.label}`}
        title={`Permissions: ${current.label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault()
            show()
          }
        }}
      >
        <ShieldCheck size={14} aria-hidden />
        <span className={styles.label}>{current.label}</span>
        <ChevronDown size={12} aria-hidden />
      </button>
      {open && (
        <div className={styles.popover}>
          <div
            ref={list}
            id={`${id}-list`}
            role="listbox"
            aria-label="Permission level"
            aria-describedby={`${id}-note`}
            tabIndex={-1}
            aria-activedescendant={optionId(active)}
            className={styles.list}
            onKeyDown={onKey}
          >
            {LEVELS.map((l, i) => (
              <div
                key={l.id}
                id={optionId(i)}
                role="option"
                aria-selected={l.id === level}
                data-active={i === active}
                className={styles.option}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => void choose(l.id)}
              >
                <span className={styles.optionLabel}>{l.label}</span>
                <span className={styles.detail}>{l.detail}</span>
              </div>
            ))}
          </div>
          <p id={`${id}-note`} className={styles.note}>
            A gate on the agent&apos;s tool calls, not a sandbox.
          </p>
        </div>
      )}
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </div>
  )
}
