import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { SessionKey } from '../../../../shared/ipc'
import { forkMessages, type ForkMessage } from './api'
import styles from './composer.module.css'

const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim()

/**
 * /fork: the session's user messages, newest first, in the slash list's place and look. The list takes focus;
 * arrows move, Enter or a click picks, Esc closes (focus goes back to the message box).
 */
export function ForkPicker({
  sessionKey,
  onPick,
  onClose
}: {
  sessionKey: SessionKey
  onPick: (m: ForkMessage) => void
  onClose: () => void
}): React.JSX.Element {
  const [items, setItems] = useState<ForkMessage[]>()
  const [error, setError] = useState<string>()
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const id = useId()

  useEffect(() => {
    let live = true
    forkMessages(sessionKey).then(
      (m) => live && setItems([...m].reverse()),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [sessionKey])
  useEffect(() => list.current?.focus(), [])
  useEffect(() => {
    list.current?.querySelector(`[data-active='true']`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active, items])

  const status = error ? `Couldn't load messages: ${error}` : !items ? 'Loading messages…' : !items.length ? 'No messages to fork from yet' : undefined
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault() // doesn't also stop a run
      e.stopPropagation()
      onClose()
      return
    }
    if (!items?.length) return
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step) {
      e.preventDefault()
      setActive((a) => (a + step + items.length) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      onPick(items[active])
    }
  }

  return (
    <ul
      ref={list}
      role="listbox"
      aria-label="Fork from a message"
      tabIndex={0}
      aria-activedescendant={items?.length ? `${id}-f${active}` : undefined}
      className={styles.commands}
      onKeyDown={onKeyDown}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onClose()}
    >
      <li role="presentation" className={styles.commandStatus}>
        Fork from a message: the conversation before it continues in a new session
      </li>
      {status !== undefined ? (
        <li role="option" aria-selected={false} aria-disabled className={styles.commandStatus}>
          {status}
        </li>
      ) : (
        items?.map((m, i) => (
          <li
            key={m.entryId}
            id={`${id}-f${i}`}
            role="option"
            aria-selected={i === active}
            data-active={i === active}
            className={styles.command}
            title={m.text}
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => onPick(m)}
          >
            <span className={styles.forkText}>{oneLine(m.text)}</span>
          </li>
        ))
      )}
    </ul>
  )
}
