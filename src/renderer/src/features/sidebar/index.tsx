import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Search, SquarePen, X } from 'lucide-react'
import { leftoverNote, type SessionKey, type SessionSummary } from '../../../../shared/ipc'
import { keyLabel, TRASH } from '../../platform'
import { errorMessage, usePiStore, type PiStore, type SessionState } from '../../store'
import { SessionRow } from './session-row'
import { groupByFolder, matchSessions, folderKey, rememberCollapsed, rememberedCollapsed, samePath } from './sessions'
import styles from './sidebar.module.css'

const toggled = (set: Set<string>, k: string): Set<string> => {
  const next = new Set(set)
  if (!next.delete(k)) next.add(k)
  return next
}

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
        (JSON.parse(signature) as [SessionKey, SessionState['status'], string | null, string | null, string][]).map(
          ([key, status, file, name, cwd]): [SessionKey, OpenSession] => [
            key,
            { key, status, sessionFile: file ?? undefined, name: name ?? undefined, cwd }
          ]
        )
      ),
    [signature]
  )
  const activeKey = usePiStore((s) => s.activeKey)
  const [list, setList] = useState<SessionSummary[] | undefined>()
  const [unreadable, setUnreadable] = useState(0)
  const [error, setError] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)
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

  const activeCwd = activeKey ? sessions[activeKey]?.cwd : undefined
  const activeFolder = activeCwd && folderKey(activeCwd)

  // Opening, starting or switching to a session opens its folder.
  useEffect(
    () =>
      usePiStore.subscribe((st, prev) => {
        const cwd = st.activeKey ? st.sessions[st.activeKey]?.cwd : undefined
        if (cwd && (st.activeKey !== prev.activeKey || cwd !== (prev.activeKey && prev.sessions[prev.activeKey]?.cwd)))
          setFolderOpen(cwd, true)
      }),
    [setFolderOpen]
  )

  const refresh = useCallback(
    (): Promise<void> =>
      window.pi.listSessions().then(
        (l) => {
          setList(l.sessions)
          setUnreadable(l.unreadable)
          setError(undefined)
        },
        (e: unknown) => setError(errorMessage(e))
      ),
    []
  )

  // Open sessions by file, and a signature that changes when a run settles, a session opens/closes or is renamed.
  const openByFile = useMemo(() => {
    const m = new Map<string, SessionKey>()
    for (const s of Object.values(sessions)) if (s.sessionFile) m.set(samePath(s.sessionFile), s.key)
    return m
  }, [sessions])
  useEffect(() => {
    void refresh()
  }, [refresh, signature])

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

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      setError(errorMessage(e))
      return
    }
    await refresh()
  }

  // Read the store at click time: a double-click must not start a second Pi for the same file. A click while a Pi
  // is starting (the launch auto-start, say) waits for it, then switches: it is never dropped.
  const open = async (s: SessionSummary): Promise<void> => {
    setFolderOpen(s.cwd, true)
    if (usePiStore.getState().opening) await usePiStore.getState().opened()
    const st = usePiStore.getState()
    const target = samePath(s.file)
    const live = Object.values(st.sessions).find((x) => x.sessionFile && samePath(x.sessionFile) === target)
    if (live && live.status !== 'exited') return st.setActive(live.key)
    if (st.opening) return // another open began meanwhile; its own click handles it
    // A dead Pi can't be switched back to life: drop it and resume its file in a fresh one.
    if (live) void st.closeSession(live.key)
    void st.openSession({ cwd: s.cwd, sessionFile: s.file })
  }

  const rename = (s: SessionSummary, name: string): Promise<void> =>
    act(async () => {
      const key = openByFile.get(samePath(s.file))
      // A live Pi owns its file: the store renames through it, and writes the file only once that Pi has exited.
      if (key) {
        const r = await usePiStore.getState().renameSession(key, name)
        if (!r.ok) throw new Error(r.error)
      } else await window.pi.renameSession(s.file, name)
    })

  // A live session moves through the store (its Pi closes, then resumes there); a closed one is just its file.
  const move = async (s: SessionSummary): Promise<void> => {
    let note: string | undefined
    await act(async () => {
      const cwd = await window.pi.pickFolder()
      if (!cwd || samePath(cwd) === samePath(s.cwd)) return
      const key = openByFile.get(samePath(s.file))
      const live = key ? usePiStore.getState().sessions[key] : undefined
      if (key && live?.status !== 'exited') await usePiStore.getState().moveSession(key, cwd)
      else {
        if (key) await usePiStore.getState().closeSession(key)
        const r = await window.pi.moveSession(s.file, cwd)
        if (r.leftover) note = leftoverNote(r.leftover, TRASH)
      }
      setFolderOpen(cwd, true)
    })
    if (note) setError(note) // after act's refresh, which clears the alert
  }

  const remove = (s: SessionSummary): Promise<void> =>
    act(async () => {
      const key = openByFile.get(samePath(s.file))
      if (key) await usePiStore.getState().closeSession(key)
      await window.pi.deleteSession(s.file)
    })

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
  const groups = groupByFolder(matchSessions(shown, query))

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
      {error && (
        <p role="alert" className={styles.error}>
          {error}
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
          const k = folderKey(g.cwd)
          // The active session's folder always shows open, even if it was collapsed while the sidebar was hidden.
          const isOpen = searching ? !searchClosed.has(k) : !collapsed.has(k) || k === activeFolder
          const id = `${listId}-${gi}`
          const rows = g.sessions.map((s) => {
            const key = openByFile.get(samePath(s.file))
            const status = key ? sessions[key]?.status : undefined
            return { s, key, running: status === 'running' || status === 'compacting' || status === 'retrying' }
          })
          return (
            <section key={g.cwd} aria-label={g.label} className={styles.group}>
              <h2 className={styles.groupLabel} title={g.cwd}>
                <button
                  type="button"
                  className={styles.groupHeader}
                  data-folder
                  aria-expanded={isOpen}
                  aria-controls={id}
                  onClick={() =>
                    searching
                      ? setSearchClosed(toggled(searchClosed, k))
                      : setFolderOpen(g.cwd, !isOpen)
                  }
                >
                  <span className={styles.groupName}>{g.label}</span>
                  {isOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
                  {!isOpen &&
                    (rows.some((r) => r.running) ? (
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
                  rows.map(({ s, key, running }) => (
                    <SessionRow
                      key={s.file}
                      session={s}
                      active={key !== undefined && key === activeKey}
                      running={running}
                      onOpen={() => void open(s)}
                      onRename={(name) => void rename(s, name)}
                      onMove={() => void move(s)}
                      onDelete={() => void remove(s)}
                    />
                  ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
