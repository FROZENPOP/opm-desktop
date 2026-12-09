import { useEffect, useRef } from 'react'
import { optionId, type PiCommand } from './commands'
import styles from './composer.module.css'

/**
 * The slash-command list above the composer box. The textarea keeps focus (it is the combobox); rows never take it.
 * `status` replaces the rows with one muted line (loading, no Pi yet, the fetch error).
 */
export function CommandList({
  id,
  commands,
  status,
  active,
  onHover,
  onPick
}: {
  id: string
  commands: PiCommand[]
  status?: string
  active: number
  onHover: (i: number) => void
  onPick: (c: PiCommand) => void
}): React.JSX.Element {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    list.current?.querySelector(`[data-active='true']`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <ul ref={list} id={id} role="listbox" aria-label="Commands" className={styles.commands}>
      {status !== undefined ? (
        <li role="option" aria-selected={false} aria-disabled className={styles.commandStatus}>
          {status}
        </li>
      ) : (
        commands.map((c, i) => (
          <li
            key={c.name}
            id={optionId(id, i)}
            role="option"
            aria-selected={i === active}
            data-active={i === active}
            className={styles.command}
            onMouseDown={(e) => e.preventDefault()} // the box keeps focus
            onMouseMove={() => i !== active && onHover(i)}
            onClick={() => onPick(c)}
          >
            <span className={styles.commandName}>/{c.name}</span>
            {c.description && <span className={styles.commandDetail}>{c.description}</span>}
          </li>
        ))
      )}
    </ul>
  )
}
