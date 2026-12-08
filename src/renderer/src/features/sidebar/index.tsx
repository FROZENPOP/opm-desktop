import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SquarePen } from 'lucide-react'
import type { RpcResult, SessionKey, SessionSummary } from '../../../../shared/ipc'
import { errorMessage, usePiStore, type PiStore } from '../../store'
import { SessionRow } from './session-row'
import { groupByFolder, samePath } from './sessions'
import styles from './sidebar.module.css'

// ponytail: chat's renameSession is on its branch, not main yet; drop this cast once it merges.
type WithRename = PiStore & { renameSession?: (key: SessionKey, name: string) => Promise<RpcResult<unknown>> }

export function Sidebar(): React.JSX.Element {
  const sessions = usePiStore((s) => s.sessions)
  const activeKey = usePiStore((s) => s.activeKey)
  const [list, setList] = useState<SessionSummary[] | undefined>()
  const [unreadable, setUnreadable] = useState(0)
  const [error, setError] = useState<string>()
  const listRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(
    (): Promise<void> =>
      // ponytail: cast until the skeleton's SessionList type merges into src/shared/ipc.ts (contract a196320).
      (window.pi.listSessions() as unknown as Promise<{ sessions: SessionSummary[]; unreadable: number }>).then(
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
  const signature = Object.values(sessions)
    .map((s) => `${s.key}:${s.status}:${s.sessionFile}:${s.name}`)
    .join('|')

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

  // Read the store at click time: a double-click must not start a second Pi for the same file.
  const open = (s: SessionSummary): void => {
    const st = usePiStore.getState()
    const target = samePath(s.file)
    const key = Object.values(st.sessions).find((x) => x.sessionFile && samePath(x.sessionFile) === target)?.key
    if (key) st.setActive(key)
    else if (!st.opening) void st.openSession({ cwd: s.cwd, sessionFile: s.file })
  }

  const rename = (s: SessionSummary, name: string): Promise<void> =>
    act(async () => {
      const key = openByFile.get(samePath(s.file))
      const st = usePiStore.getState() as WithRename
      // A running Pi owns its file: rename through it, never write underneath it.
      if (key && st.renameSession) {
        const r = await st.renameSession(key, name)
        if (!r.ok) throw new Error(r.error)
      } else if (key) throw new Error('This session is open; rename it once the store supports it.')
      else await window.pi.renameSession(s.file, name)
    })

  const remove = (s: SessionSummary): Promise<void> =>
    act(async () => {
      const key = openByFile.get(samePath(s.file))
      if (key) await usePiStore.getState().closeSession(key)
      await window.pi.deleteSession(s.file)
    })

  // Arrow keys move between rows; Tab still reaches each one.
  const onListKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
    const i = rows.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    e.preventDefault()
    rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  const groups = groupByFolder(list ?? [])

  return (
    <div className={styles.sidebar}>
      <button type="button" className={styles.newSession} onClick={newSession} title="New session (Ctrl+N)">
        <SquarePen size={15} aria-hidden />
        New session
      </button>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {unreadable > 0 && (
        <p role="status" className={styles.error}>
          {unreadable === 1 ? '1 session could not be read.' : `${unreadable} sessions could not be read.`}
        </p>
      )}
      <div ref={listRef} className={styles.list} onKeyDown={onListKey}>
        {list && list.length === 0 && <p className={styles.empty}>No sessions yet</p>}
        {groups.map((g) => (
          <section key={g.cwd} aria-label={g.label} className={styles.group}>
            <h2 className={styles.groupLabel} title={g.cwd}>
              {g.label}
            </h2>
            {g.sessions.map((s) => {
              const key = openByFile.get(samePath(s.file))
              const status = key ? sessions[key]?.status : undefined
              return (
                <SessionRow
                  key={s.file}
                  session={s}
                  active={key !== undefined && key === activeKey}
                  running={status === 'running' || status === 'compacting' || status === 'retrying'}
                  onOpen={() => open(s)}
                  onRename={(name) => void rename(s, name)}
                  onDelete={() => void remove(s)}
                />
              )
            })}
          </section>
        ))}
      </div>
    </div>
  )
}
