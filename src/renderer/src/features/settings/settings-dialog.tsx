import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { InstructionsEditor } from './instructions-editor'
import { ThemeChoice } from './theme-choice'
import styles from './settings.module.css'

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select, textarea:not(:disabled), [tabindex]'

/**
 * The Settings window: a modal over the shell. Esc, the × or a backdrop click closes it; Tab stays inside; focus goes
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
  const titleId = useId()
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
        <section aria-labelledby={generalId} className={styles.section}>
          <h3 id={generalId} className={styles.heading}>
            General
          </h3>
          <ThemeChoice />
          <InstructionsEditor autoFocus={focus === 'instructions'} />
        </section>
      </div>
    </div>
  )
}
