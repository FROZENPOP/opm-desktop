import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import styles from './dialogs.module.css'

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), textarea:not(:disabled), [tabindex]'

/**
 * A modal over the shell for the app's commands (/tree, /help, the quit confirm). Esc, the × or a backdrop click
 * closes it; Tab stays inside; focus goes back to where it was (the message box). Mount it only while open.
 */
export function Modal({
  title,
  onClose,
  children,
  alert = false,
  wide = false
}: {
  title: string
  onClose: () => void
  children: ReactNode
  /** An alertdialog with no × (a confirm); its own buttons close it. */
  alert?: boolean
  wide?: boolean
}): React.JSX.Element {
  const [opener] = useState(() => document.activeElement)
  const dialog = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useEffect(() => {
    // An autoFocus button inside wins; otherwise the dialog itself.
    if (!dialog.current?.contains(document.activeElement)) dialog.current?.focus()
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
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
        data-wide={wide || undefined}
        onKeyDown={onKeyDown}
      >
        <header className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            {title}
          </h2>
          {!alert && (
            <button type="button" className={styles.close} aria-label="Close" title="Close (Esc)" onClick={onClose}>
              <X size={16} aria-hidden />
            </button>
          )}
        </header>
        <div className={styles.body}>{children}</div>
      </div>
    </div>
  )
}
