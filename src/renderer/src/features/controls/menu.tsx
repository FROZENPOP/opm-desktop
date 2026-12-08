import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import styles from './menu.module.css'

export interface MenuItem {
  id: string
  label: string
  detail?: string
  group?: string
  /** Tooltip, e.g. a full path when `detail` is shortened. */
  title?: string
}

interface MenuProps {
  /** Button content. */
  label: ReactNode
  /** Accessible name of the button and its listbox. */
  name: string
  title?: string
  icon?: ReactNode
  disabled?: boolean
  items: MenuItem[]
  selectedId?: string
  onSelect(id: string): void
  /** Shows a filter box with this label. */
  searchLabel?: string
}

/** A button with a popover listbox: click/Enter/Space/ArrowDown opens, arrows move, Enter picks, Esc closes. */
export function Menu(p: MenuProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const id = useId()

  const q = query.trim().toLowerCase()
  const shown = q
    ? p.items.filter((i) => `${i.label} ${i.detail ?? ''} ${i.group ?? ''}`.toLowerCase().includes(q))
    : p.items
  const optionId = (i: number): string => `${id}-o${i}`

  // A control that becomes disabled (e.g. while Pi starts) closes its menu, so nothing in it can be picked.
  if (open && p.disabled) setOpen(false)

  const show = (): void => {
    setQuery('')
    setActive(Math.max(0, p.items.findIndex((i) => i.id === p.selectedId)))
    setOpen(true)
  }
  const close = (): void => {
    setOpen(false)
    button.current?.focus()
  }
  const choose = (item: MenuItem): void => {
    close()
    p.onSelect(item.id)
  }

  useEffect(() => {
    if (!open) return
    ;(input.current ?? list.current)?.focus()
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // Keep the popover inside the window: shift it left when it would run past the right edge.
  useLayoutEffect(() => {
    if (!open) return
    const clamp = (): void => {
      const el = popover.current
      if (!el) return
      el.style.left = ''
      const r = el.getBoundingClientRect()
      const over = r.right - (window.innerWidth - 8)
      if (over > 0) el.style.left = `${-Math.min(over, Math.max(0, r.left - 8))}px`
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [open, p.items])

  useEffect(() => {
    if (open) document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' })
  })

  const onKey = (e: KeyboardEvent): void => {
    const last = shown.length - 1
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: last
    }
    if (e.key in moves) setActive(Math.max(0, moves[e.key]))
    else if (e.key === 'Enter' && shown[active]) choose(shown[active])
    else if (e.key === 'Escape') close()
    else if (e.key === 'Tab') setOpen(false)
    else return
    if (e.key !== 'Tab') {
      e.preventDefault()
      e.stopPropagation() // Esc here closes the menu; it must not also stop a run
    }
  }

  const listId = `${id}-list`
  const activeId = shown[active] ? optionId(active) : undefined
  return (
    <div ref={root} className={styles.root}>
      <button
        ref={button}
        type="button"
        className={styles.button}
        aria-label={p.name}
        title={p.title}
        disabled={p.disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault()
            show()
          }
        }}
      >
        {p.icon}
        <span className={styles.label}>{p.label}</span>
        <ChevronDown size={12} aria-hidden />
      </button>
      {open && (
        <div ref={popover} className={styles.popover}>
          {p.searchLabel && (
            <input
              ref={input}
              className={styles.search}
              aria-label={p.searchLabel}
              placeholder={`${p.searchLabel}…`}
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={activeId}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActive(0)
              }}
              onKeyDown={onKey}
            />
          )}
          <div
            ref={list}
            id={listId}
            role="listbox"
            aria-label={p.name}
            tabIndex={-1}
            aria-activedescendant={p.searchLabel ? undefined : activeId}
            className={styles.list}
            onKeyDown={onKey}
          >
            {shown.length === 0 && <div className={styles.empty}>No matches</div>}
            {shown.map((item, i) => {
              const heading = item.group !== undefined && item.group !== shown[i - 1]?.group
              return (
                <Fragment key={item.id}>
                  {heading && (
                    <div className={styles.group} role="presentation">
                      {item.group}
                    </div>
                  )}
                  <div
                    id={optionId(i)}
                    role="option"
                    aria-selected={item.id === p.selectedId}
                    data-active={i === active}
                    className={styles.option}
                    title={item.title}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(item)}
                  >
                    <span className={styles.optionLabel}>{item.label}</span>
                    {item.detail && <span className={styles.detail}>{item.detail}</span>}
                  </div>
                </Fragment>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
