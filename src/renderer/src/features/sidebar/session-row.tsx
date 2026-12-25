import { useEffect, useRef, useState } from 'react'
import type { SessionSummary } from '../../../../shared/ipc'
import { TRASH } from '../../platform'
import { visibleText } from '../../visible-text'
import type { Doing } from './archive'
import { Late } from './late'
import { relativeTime, rowTitle } from './sessions'
import styles from './sidebar.module.css'

interface Props {
  session: SessionSummary
  active: boolean
  running: boolean
  /** Being done to it right now: until that ends the row takes no other action. */
  doing?: Doing
  /** Working, or waiting for an answer: it can't be archived now. */
  busy: boolean
  onOpen(): void
  onRename(name: string): void
  /** Archives it, or brings an archived one back; absent when this build can't. */
  onArchive?(): void
  /** Absent for an archived session. */
  onMove?(): void
  onDelete(): void
}

type Mode = 'view' | 'menu' | 'rename' | 'confirm'

export function SessionRow({ session, active, running, doing, busy, onOpen, onRename, onArchive, onMove, onDelete }: Props): React.JSX.Element {
  const [asked, setMode] = useState<Mode>('view')
  const mode = doing ? 'view' : asked
  const away = doing !== undefined && doing !== 'Renaming' // it leaves its place, or the list
  const rowRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const title = rowTitle(session)
  const archiveOff = busy && !session.archived

  // Focus moves in the commit that changes mode. A focus deferred to the next frame could land after the menu
  // had reopened, blur it and close it.
  const refocusRow = useRef(false)
  useEffect(() => {
    if (mode === 'menu') {
      menuRef.current?.scrollIntoView?.({ block: 'nearest' }) // under the last row of a long list
      menuRef.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    } else if (mode === 'view' && refocusRow.current) rowRef.current?.focus()
    refocusRow.current = false
  }, [mode])

  const back = (): void => {
    refocusRow.current = true
    setMode('view')
  }

  const onRowKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      if (!doing) setMode('menu')
    }
  }

  const onMenuKey = (e: React.KeyboardEvent): void => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') {
      e.preventDefault() // chat aborts the run on any un-prevented window Esc
      back()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
    }
  }

  if (mode === 'rename') {
    return (
      <input
        className={styles.rename}
        aria-label="Session name"
        data-rename
        defaultValue={session.name ?? session.firstPrompt ?? ''}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const name = e.currentTarget.value.trim()
            back()
            if (name && name !== session.name) onRename(name)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            back()
          }
        }}
        onBlur={() => setMode('view')}
      />
    )
  }

  return (
    <div className={styles.rowWrap}>
      <button
        ref={rowRef}
        type="button"
        className={styles.row}
        data-row
        data-file={session.file}
        aria-current={active ? 'true' : undefined}
        aria-busy={doing !== undefined || undefined}
        aria-disabled={away || undefined}
        title={title}
        onClick={() => {
          if (!away) onOpen()
        }}
        onDoubleClick={() => {
          if (!doing) setMode('rename')
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!doing) setMode('menu')
        }}
        onKeyDown={onRowKey}
      >
        <span className={styles.rowTitle}>{title}</span>
        {running && <span className={styles.dot} data-testid="running" aria-label="Running" />}
        <span className={styles.time}>
          {doing ? <Late before={relativeTime(session.updatedAt)}>{doing}…</Late> : relativeTime(session.updatedAt)}
        </span>
      </button>
      {mode === 'menu' && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="Session actions"
          className={styles.menu}
          onKeyDown={onMenuKey}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setMode('view')
          }}
        >
          <button type="button" role="menuitem" onClick={() => setMode('rename')}>
            Rename
          </button>
          {onArchive && (
            <button
              type="button"
              role="menuitem"
              aria-disabled={archiveOff || undefined}
              className={styles.archiveItem}
              onClick={() => {
                if (archiveOff) return
                back()
                onArchive()
              }}
            >
              {session.archived ? 'Unarchive' : 'Archive'}
              {archiveOff && <span className={styles.why}>Stop it first</span>}
            </button>
          )}
          {onMove && (
            <button
              type="button"
              role="menuitem"
              title={visibleText(session.cwd)}
              onClick={() => {
                setMode('view')
                onMove()
              }}
            >
              Move to folder…
            </button>
          )}
          <button type="button" role="menuitem" className={styles.danger} onClick={() => setMode('confirm')}>
            Delete
          </button>
        </div>
      )}
      {mode === 'confirm' && (
        <div role="alertdialog" aria-label="Delete session" className={styles.confirm} onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              back()
            }
          }}>
          <p>Delete “{title}”? It moves to the {TRASH}.</p>
          <div>
            <button
              type="button"
              className={styles.danger}
              onClick={() => {
                back()
                onDelete()
              }}
            >
              Delete
            </button>
            <button type="button" autoFocus onClick={back}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
