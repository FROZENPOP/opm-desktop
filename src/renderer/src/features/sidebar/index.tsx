import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ChevronDown, ChevronRight, Search, SquarePen, X } from 'lucide-react'
import { leftoverNote, type SessionKey, type SessionSummary } from '../../../../shared/ipc'
import { keyLabel, TRASH } from '../../platform'
import { errorMessage, usePiStore, type PiStore, type SessionState } from '../../store'
import { keepDraft, moveDraft } from '../chat/drafts'
import { usePending } from '../permissions/pending'
import { VisiblePath } from '../../visible-path'
import { visiblePath } from '../../visible-text'
import { archiveSession, asOwn, deleteSession, unarchiveSession, useArchive, whileDoing, type Doing } from './archive'
import { Late } from './late'
import { SessionRow } from './session-row'
import { groupByFolder, matchSessions, folderKey, rememberCollapsed, rememberedCollapsed, rowTitle, samePath } from './sessions'
import styles from './sidebar.module.css'

const toggled = (set: Set<string>, k: string): Set<string> => {
  const next = new Set(set)
  if (!next.delete(k)) next.add(k)
  return next
}

/** The Archived group's place in the sets of closed groups, where folders go by their path. */
const ARCHIVED = ':archived'

/** How long an alert has to have been in view before coming back to the window takes it away. */
export const READ_MS = 5000

/** What the sidebar shows of an open session. */
type OpenSession = Pick<SessionState, 'key' | 'status' | 'sessionFile' | 'name' | 'cwd'>

// A string that changes only when what the sidebar shows changes (a run starts or settles, a session opens, closes,
// moves or is renamed), so a streaming reply never re-renders the list.
const openSignature = (st: PiStore): string =>
  JSON.stringify(
    Object.values(st.sessions).map((s) => {
      // Pi writes a new session's file with its first message. One a phone started isn't on screen, so it has to be
      // listed as soon as there is a file, not only when its first run is over: it may be waiting for an approval.
      const begun = s.fromPhone ? Math.min(s.messages.length, 2) : 0
      return [s.key, s.status, s.sessionFile, s.name, s.cwd, begun]
    })
  )

export function Sidebar(): React.JSX.Element {
  const signature = usePiStore(openSignature)
  const sessions = useMemo(
    () =>
      Object.fromEntries(
        (JSON.parse(signature) as [SessionKey, SessionState['status'], string | null, string | null, string | null][]).map(
          ([key, status, file, name, cwd]): [SessionKey, OpenSession] => [
            key,
            { key, status, sessionFile: file ?? undefined, name: name ?? undefined, cwd: cwd ?? undefined }
          ]
        )
      ),
    [signature]
  )
  const activeKey = usePiStore((s) => s.activeKey)
  const waiting = usePending(useShallow((s) => Object.keys(s.dialogs))) // for an answer
  const { undo, open: archivedOpen, doing } = useArchive()
  const [list, setList] = useState<SessionSummary[] | undefined>()
  const [unreadable, setUnreadable] = useState(0)
  const [error, setError] = useState<string>() // an action's
  const [listError, setListError] = useState<string>()
  const errorRef = useRef<HTMLParagraphElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const undoRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(rememberedCollapsed)
  const listId = useId()
  // While searching, headers toggle a throwaway set instead, so the saved state is untouched; a new query resets it.
  const [searchClosed, setSearchClosed] = useState(() => new Set<string>())
  const changeQuery = (q: string): void => {
    setQuery(q)
    setSearchClosed(new Set())
  }
  const searching = query.trim() !== ''

  const setFolderOpen = useCallback((cwd: string, open: boolean): void => {
    setCollapsed((prev) => {
      const k = folderKey(cwd)
      if (prev.has(k) !== open) return prev
      const next = toggled(prev, k)
      rememberCollapsed(next)
      return next
    })
  }, [])

  // An archived session on screen, to read it, is in the Archived group and not in its folder.
  const activeFile = activeKey ? sessions[activeKey]?.sessionFile : undefined
  const isArchived = (file: string | undefined): boolean =>
    file !== undefined && (list ?? []).some((s) => s.archived && samePath(s.file) === samePath(file))
  const activeCwd = activeKey ? sessions[activeKey]?.cwd : undefined
  const activeFolder = isArchived(activeFile) ? ARCHIVED : activeCwd && folderKey(activeCwd)
  const isArchivedNow = useRef(isArchived)
  useEffect(() => {
    isArchivedNow.current = isArchived
  })

  // Opening, starting or switching to a session opens its folder.
  useEffect(
    () =>
      usePiStore.subscribe((st, prev) => {
        const now = st.activeKey ? st.sessions[st.activeKey] : undefined
        const cwd = isArchivedNow.current(now?.sessionFile) ? undefined : now?.cwd
        if (cwd && (st.activeKey !== prev.activeKey || cwd !== (prev.activeKey && prev.sessions[prev.activeKey]?.cwd)))
          setFolderOpen(cwd, true)
      }),
    [setFolderOpen]
  )

  // Several can be under way (a phone's change, a run that ends): an older answer never replaces a newer one.
  const asked = useRef(0)
  const shownAnswer = useRef(0)
  const refresh = useCallback((): Promise<void> => {
    const n = ++asked.current
    const newest = (): boolean => n > shownAnswer.current && ((shownAnswer.current = n), true)
    return window.pi.listSessions().then(
      (l) => {
        if (!newest()) return
        setList(l.sessions)
        setUnreadable(l.unreadable)
        setListError(undefined)
      },
      (e: unknown) => {
        if (newest()) setListError(errorMessage(e))
      }
    )
  }, [])

  // Open sessions by file, and a signature that changes when a run settles, a session opens/closes or is renamed.
  const openByFile = useMemo(() => {
    const m = new Map<string, SessionKey>()
    for (const s of Object.values(sessions)) if (s.sessionFile) m.set(samePath(s.sessionFile), s.key)
    return m
  }, [sessions])
  useEffect(() => {
    void refresh()
  }, [refresh, signature])

  // What an action has to say stays until the next one, or until the owner, who had the time to read it, comes back to
  // the window. A refusal can come while they are in another app, and a list read again for another reason (a run that
  // starts right after a refusal) must not take it away.
  useEffect(() => {
    if (!error) return
    let since = document.hasFocus() ? Date.now() : undefined // when the owner had it before them
    let read = false
    const onFocus = (): void => {
      if (read) setError(undefined)
      else since = Date.now()
    }
    const onBlur = (): void => {
      read = since !== undefined && Date.now() - since >= READ_MS
      since = undefined
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [error])

  // Renamed, archived, brought back or deleted from a phone, or brought back by a message.
  useEffect(() => window.pi.onSessionChanged?.(() => void refresh()), [refresh])

  useEffect(() => {
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  // The shell's Ctrl+N does the same. Ignored while a Pi is starting, so repeats never spawn a second one.
  const newSession = (): void => {
    const { sessions, activeKey, opening, openSession, setActive } = usePiStore.getState()
    if (opening) return
    const cwd = activeKey ? sessions[activeKey]?.cwd : undefined
    if (cwd) void openSession({ cwd })
    else setActive(undefined)
  }

  const showError = useRef(false)
  const say = (text: string): void => {
    showError.current = true
    setError(text)
  }
  /** Runs an action on a row, one at a time per session. False when it was refused, and then the alert says why. */
  const act = async (s: SessionSummary, what: Doing, work: () => Promise<unknown>, failed?: string): Promise<boolean> => {
    if (useArchive.getState().doing[samePath(s.file)]) return false
    setError(undefined)
    try {
      await whileDoing(s, what, work)
    } catch (e) {
      say(failed ? `${failed}: ${errorMessage(e)}` : errorMessage(e))
      return false
    }
    await refresh()
    return true
  }

  // Read the store at click time: a double-click must not start a second Pi for the same file. A click while a Pi
  // is starting (the launch auto-start, say) waits for it, then switches: it is never dropped.
  const open = async (s: SessionSummary): Promise<void> => {
    if (!s.archived) setFolderOpen(s.cwd, true)
    if (usePiStore.getState().opening) await usePiStore.getState().opened()
    const st = usePiStore.getState()
    const target = samePath(s.file)
    const live = Object.values(st.sessions).find((x) => x.sessionFile && samePath(x.sessionFile) === target)
    if (live && live.status !== 'exited') return st.setActive(live.key)
    if (st.opening) return // another open began meanwhile; its own click handles it
    // A dead Pi can't be switched back to life: drop it and resume its file in a fresh one.
    if (live) {
      keepDraft(live.key, s.file, rowTitle(s)) // what was in its box is in the new one's
      void st.closeSession(live.key)
    }
    void st.openSession({ cwd: s.cwd, sessionFile: s.file })
  }

  const rename = (s: SessionSummary, name: string): Promise<unknown> =>
    act(s, 'Renaming', async () => {
      const key = openByFile.get(samePath(s.file))
      // The store shows the new name in its order among others that come meanwhile.
      if (key) {
        const r = await usePiStore.getState().renameSession(key, name)
        if (!r.ok) throw new Error(r.error)
      } else await window.pi.renameSession(s.file, name)
    })

  // A live session moves through the store (its Pi closes, then resumes there); a closed one is just its file.
  const move = async (s: SessionSummary): Promise<void> => {
    const cwd = await window.pi.pickFolder().catch((e: unknown) => say(errorMessage(e)))
    if (!cwd || samePath(cwd) === samePath(s.cwd)) return
    let note: string | undefined
    await act(s, 'Moving', async () => {
      const key = openByFile.get(samePath(s.file))
      const live = key ? usePiStore.getState().sessions[key] : undefined
      if (key && live?.status !== 'exited') await usePiStore.getState().moveSession(key, cwd)
      else {
        if (key) {
          keepDraft(key, s.file, rowTitle(s))
          await usePiStore.getState().closeSession(key)
        }
        const r = await window.pi.moveSession(s.file, cwd)
        moveDraft(s.file, r.file)
        if (r.leftover) note = leftoverNote(r.leftover, TRASH)
      }
      setFolderOpen(cwd, true)
    })
    if (note) say(note)
  }

  const remove = (s: SessionSummary): Promise<unknown> =>
    act(s, 'Deleting', () =>
      asOwn(s.file, 'deleted', () => deleteSession(s.file))
    )

  // Where the focus goes from a row that leaves its place: to Undo, or along with the row. Not if the owner has moved it
  // somewhere else meanwhile.
  const follow = useRef<{ file: string; to: 'undo' | 'row' } | undefined>(undefined)
  useEffect(() => {
    if (showError.current && errorRef.current) {
      showError.current = false
      errorRef.current.scrollIntoView?.({ block: 'nearest' })
    }
    if (!follow.current) return
    const { file, to } = follow.current
    const has = document.activeElement
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])].find((r) => r.dataset.file === file)
    if (has && has !== document.body && has !== row && has !== undoRef.current) return void (follow.current = undefined)
    if (to === 'row' && isArchived(file)) return // still drawn where it was
    const el = to === 'undo' ? undoRef.current : row
    if (!el) return
    follow.current = undefined
    el.focus()
  })

  // Undo leaves while it has the focus: that goes to the Archived header, the last one, and not to nowhere.
  useEffect(
    () =>
      useArchive.subscribe((st) => {
        if (st.undo || follow.current || !undoRef.current || document.activeElement !== undoRef.current) return
        ;[...(listRef.current?.querySelectorAll<HTMLElement>('[data-folder]') ?? [])].at(-1)?.focus()
      }),
    []
  )

  const mark = async (s: SessionSummary, what: Doing, work: () => Promise<void>, failed: string): Promise<void> => {
    if (useArchive.getState().doing[samePath(s.file)]) return
    const next = { file: s.file, to: what === 'Archiving' ? ('undo' as const) : ('row' as const) }
    follow.current = next // before it is done: the list can change before we hear so
    if (!(await act(s, what, work, `${failed} “${rowTitle(s)}”`)) && follow.current === next) follow.current = undefined
  }
  const archive = (s: SessionSummary): Promise<void> => mark(s, 'Archiving', () => archiveSession(s), "Couldn't archive")
  const unarchive = (s: SessionSummary): Promise<void> =>
    mark(
      s,
      'Bringing back',
      async () => {
        await unarchiveSession(s.file)
        setFolderOpen(s.cwd, true)
      },
      "Couldn't bring back"
    )

  // Arrow keys move between folder headers and visible rows; Tab still reaches each one. ArrowLeft on a row goes to its
  // header; ArrowLeft/ArrowRight on a header collapse/open it.
  const onListKey = (e: React.KeyboardEvent): void => {
    const el = document.activeElement as HTMLElement | null
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const header = el?.closest('section')?.querySelector<HTMLElement>('[data-folder]')
      if (!el || !header) return
      if (el.hasAttribute('data-row')) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          header.focus()
        }
      } else if (el === header && (header.getAttribute('aria-expanded') === 'true') === (e.key === 'ArrowLeft')) {
        e.preventDefault()
        header.click()
      }
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row], [data-folder]') ?? [])]
    const i = items.indexOf(el as HTMLElement)
    if (i < 0) return
    e.preventDefault()
    items[Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  // An open session's name comes from its Pi: it may not have reached the file yet. Search sees the shown name.
  const shown = (list ?? []).map((s) => {
    const key = openByFile.get(samePath(s.file))
    const name = key ? sessions[key]?.name : undefined
    return name ? { ...s, name } : s
  })
  const undoDoing = undo && doing[samePath(undo.file)]?.what
  const archivedLine = undo && `Archived “${rowTitle(undo)}”`
  const matches = matchSessions(shown, query)
  const archivedOnes = matches.filter((s) => s.archived)
  const groups = [
    ...groupByFolder(matches.filter((s) => !s.archived)).map((g) => ({ ...g, id: folderKey(g.cwd) })),
    ...(archivedOnes.length ? [{ id: ARCHIVED, cwd: undefined, label: 'Archived', sessions: archivedOnes }] : [])
  ]

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return // the IME owns Enter and Esc mid-composition
    if (e.key === 'Enter') {
      const first = groups[0]?.sessions[0]
      if (!first) return
      e.preventDefault()
      void open(first)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      listRef.current?.querySelector<HTMLElement>('[data-row]')?.focus()
    } else if (e.key === 'Escape') {
      e.preventDefault() // chat aborts the run on any un-prevented window Esc
      if (query) changeQuery('')
      else e.currentTarget.blur()
    }
  }

  return (
    <div className={styles.sidebar}>
      <button type="button" className={styles.newSession} onClick={newSession} title={keyLabel('New session (Ctrl+N)')}>
        <SquarePen size={15} aria-hidden />
        New session
      </button>
      <div className={styles.search}>
        <Search size={14} aria-hidden className={styles.searchIcon} />
        <input
          ref={searchRef}
          type="text"
          role="searchbox"
          aria-label="Search sessions"
          placeholder="Search sessions"
          title={keyLabel('Search sessions (Ctrl+K)')}
          className={styles.searchInput}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => changeQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
        {query && (
          <button
            type="button"
            className={styles.clear}
            aria-label="Clear search"
            title="Clear search"
            onClick={() => {
              changeQuery('')
              searchRef.current?.focus()
            }}
          >
            <X size={14} aria-hidden />
          </button>
        )}
      </div>
      {(error ?? listError) && (
        <p ref={errorRef} role="alert" className={styles.error}>
          {error ?? listError}
        </p>
      )}
      {unreadable > 0 && (
        <p role="status" className={styles.error}>
          {unreadable === 1
            ? '1 session file or folder could not be read.'
            : `${unreadable} session files or folders could not be read.`}
        </p>
      )}
      <div ref={listRef} className={styles.list} onKeyDown={onListKey}>
        {list && list.length === 0 && <p className={styles.empty}>No sessions yet</p>}
        {list && list.length > 0 && groups.length === 0 && (
          <p role="status" className={styles.empty}>
            No sessions match
          </p>
        )}
        {groups.map((g, gi) => {
          // While searching, every group with a match shows open; the saved state is left alone.
          const k = g.id
          // The active session's folder always shows open, even if it was collapsed while the sidebar was hidden.
          const closed = g.cwd === undefined ? !archivedOpen : collapsed.has(k)
          const isOpen = searching ? !searchClosed.has(k) : !closed || k === activeFolder
          const toggle = (): void => {
            if (searching) setSearchClosed(toggled(searchClosed, k))
            else if (g.cwd === undefined) useArchive.setState({ open: !isOpen })
            else setFolderOpen(g.cwd, !isOpen)
          }
          const id = `${listId}-${gi}`
          const rows = g.sessions.map((s) => {
            const key = openByFile.get(samePath(s.file))
            const status = key ? sessions[key]?.status : undefined
            const running = status === 'running' || status === 'compacting' || status === 'retrying'
            return { s, key, running, busy: running || (key !== undefined && waiting.includes(key)) }
          })
          return (
            <section key={k} aria-label={g.label} className={styles.group}>
              <h2 className={styles.groupLabel} title={g.cwd && visiblePath(g.cwd)}>
                <button
                  type="button"
                  className={styles.groupHeader}
                  data-folder
                  aria-expanded={isOpen}
                  aria-controls={id}
                  onClick={toggle}
                >
                  <span className={styles.groupName}>
                    <VisiblePath path={g.label} />
                  </span>
                  {isOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                  {(!isOpen || g.cwd === undefined) &&
                    (!isOpen && rows.some((r) => r.running) ? (
                      <span className={styles.dot} data-testid="running" aria-label="Running" />
                    ) : (
                      <span className={styles.count} aria-label={`${g.sessions.length} sessions`}>
                        {g.sessions.length}
                      </span>
                    ))}
                </button>
              </h2>
              <div id={id} className={styles.groupList}>
                {isOpen &&
                  rows.map(({ s, key, running, busy }) => (
                    <SessionRow
                      key={s.file}
                      session={s}
                      active={key !== undefined && key === activeKey}
                      running={running}
                      doing={doing[samePath(s.file)]?.what}
                      busy={busy}
                      onOpen={() => void open(s)}
                      onRename={(name) => void rename(s, name)}
                      onArchive={window.pi.archiveSession && (() => void (s.archived ? unarchive(s) : archive(s)))}
                      onMove={s.archived ? undefined : () => void move(s)}
                      onDelete={() => void remove(s)}
                    />
                  ))}
              </div>
            </section>
          )
        })}
      </div>
      <p aria-live="polite" className={styles.srOnly}>
        {Object.entries(doing).map(([file, d]) => (
          <Late key={file}>{`${d.what} “${d.title}”… `}</Late>
        ))}
      </p>
      {undo && undoDoing !== 'Deleting' && (
        <div className={styles.foot}>
          <p role="status" title={rowTitle(undo)}>
            {undoDoing === 'Bringing back' ? (
              <Late before={archivedLine}>Bringing back “{rowTitle(undo)}”…</Late>
            ) : (
              archivedLine
            )}
          </p>
          <button
            ref={undoRef}
            type="button"
            aria-label={`Undo archiving “${rowTitle(undo)}”`}
            aria-disabled={undoDoing !== undefined || undefined}
            onClick={() => void unarchive(undo)}
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}
