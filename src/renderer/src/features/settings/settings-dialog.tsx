import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { InstructionsEditor } from './instructions-editor'
import { RemoteControl } from './remote-control'
import { ThemeChoice } from './theme-choice'
import styles from './settings.module.css'

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea:not(:disabled), [tabindex]'

const SECTIONS = [
  { id: 'general', label: 'General' },
  { id: 'remote', label: 'Remote control' }
] as const
type Section = (typeof SECTIONS)[number]['id']

/**
 * The Settings window: a modal over the shell, one section at a time (the tabs on the left). Esc, the × or a backdrop click closes it; Tab stays inside; focus goes
 * back to what had it before (the gear button, or wherever Ctrl+, was pressed). Mount it only while open.
 */
export function SettingsDialog({
  onClose,
  focus
}: {
  onClose: () => void
  /** 'instructions' (the composer's /instructions) puts the caret in the Instructions box once it has loaded. */
  focus?: 'instructions'
}): React.JSX.Element {
  const [opener] = useState(() => document.activeElement)
  const dialog = useRef<HTMLDivElement>(null)
  const [section, setSection] = useState<Section>('general')
  const titleId = useId()
  const tabsId = useId()
  const generalId = useId()

  useEffect(() => {
    // The dialog itself, labelled "Settings": the stored theme is still loading, so which radio is checked isn't known.
    dialog.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [opener])

  // Keys stay in the modal: the shell's shortcuts and chat's Esc (stop the run) don't see them.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'Tab') {
      // Tab stops only: a roving radiogroup's unchecked radios are tabindex -1.
      const all = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((el) => el.tabIndex >= 0)
      const first = all[0]
      const last = all[all.length - 1]
      if (!first || !last) return e.preventDefault()
      const at = document.activeElement
      if (e.shiftKey && (at === first || at === dialog.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && at === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  // Arrows move between the sections and show them, wrapping; Home and End jump to the ends.
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const at = SECTIONS.findIndex((s) => s.id === section)
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
    const to = step !== undefined ? (at + step + SECTIONS.length) % SECTIONS.length : { Home: 0, End: SECTIONS.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    setSection(SECTIONS[to].id)
    e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[to]?.focus()
  }

  return (
    <div className={styles.backdrop} data-testid="settings-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
        onKeyDown={onKeyDown}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            Settings
          </h2>
          <button type="button" className={styles.close} aria-label="Close settings" title="Close (Esc)" onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </header>
        <div className={styles.body}>
          <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" className={styles.tabs} onKeyDown={onTabKey}>
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                id={`${tabsId}-${s.id}`}
                type="button"
                role="tab"
                aria-selected={section === s.id}
                aria-controls={`${tabsId}-panel`}
                tabIndex={section === s.id ? 0 : -1}
                className={styles.tab}
                onClick={() => setSection(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${section}`} className={styles.panel}>
            {section === 'general' ? (
              <section aria-labelledby={generalId} className={styles.section}>
                <h3 id={generalId} className={styles.heading}>
                  General
                </h3>
                <ThemeChoice />
                <InstructionsEditor autoFocus={focus === 'instructions'} />
              </section>
            ) : (
              <RemoteControl />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
