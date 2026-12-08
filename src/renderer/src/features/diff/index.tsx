import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { usePiStore, type SessionState } from '../../store'
import { baseName, changeOf, changePath, findRun, relativePath } from './diff-model'
import { DiffView } from './diff-view'
import { FileView } from './file-view'
import { UndoButton } from './undo-button'
import styles from './diff-pane.module.css'

type View = 'diff' | 'file'

/** Right pane: the change an edit/write tool call made, and the file as it is now. While no diff is open, only "Undo last run" (when there is one). */
export function DiffPane(): React.JSX.Element | null {
  const session = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey] : undefined))
  const openDiff = usePiStore((s) => s.openDiff)
  const closeDiff = usePiStore((s) => s.closeDiff)
  // Tool calls opened so far, per session: each stays as a tab until closed.
  const [opened, setOpened] = useState<Record<string, string[]>>({})
  const [view, setView] = useState<View>('diff')

  const target = session?.diffTarget
  const isOpen = Boolean(session && target)
  const tabs = session ? (opened[session.key] ?? []) : []
  if (session && target && !tabs.includes(target)) {
    setOpened({ ...opened, [session.key]: [...tabs, target] }) // adjust state during render, before paint
  }

  // Opening (or showing another change from outside the pane) moves focus into the pane, so Esc closes the pane
  // instead of reaching the composer; closing returns focus to where it came from, or to the composer.
  const panelRef = useRef<HTMLDivElement>(null)
  const returnTo = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const panel = panelRef.current
    const active = document.activeElement
    if (!panel || panel.closest('aside')?.contains(active)) return
    returnTo.current = active instanceof HTMLElement && active !== document.body ? active : null
    panel.focus({ preventScroll: true }) // still sliding in: scrolling to it would shift the whole shell
  }, [target])
  useEffect(() => {
    if (!isOpen) return
    return () => {
      const back = returnTo.current?.isConnected ? returnTo.current : document.querySelector<HTMLElement>('textarea[aria-label="Message"]')
      back?.focus()
    }
  }, [isOpen])

  if (!session || !target) return <UndoButton alone />

  const run = findRun(session, target)
  const change = run ? changeOf(run) : undefined
  const path = change?.path ?? ''
  const labels = tabLabels(session, tabs)

  const closeTab = (id: string): void => {
    const rest = tabs.filter((t) => t !== id)
    setOpened({ ...opened, [session.key]: rest })
    if (rest.length === 0) closeDiff()
    else if (id === target) openDiff(rest[Math.min(tabs.indexOf(id), rest.length - 1)])
  }

  const onTabKey = (e: React.KeyboardEvent, i: number): void => {
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1
    if (next < 0 || next >= tabs.length) return
    e.preventDefault()
    openDiff(tabs[next])
    document.getElementById(`diff-tab-${tabs[next]}`)?.focus()
  }

  return (
    <aside
      className={styles.pane}
      aria-label="Changes"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault() // the composer aborts a run on any Esc that isn't default-prevented
          e.stopPropagation()
          closeDiff()
        }
      }}
    >
      <div className={styles.slide}>
        <UndoButton />
        <div className={styles.tabs} role="tablist" aria-label="Changed files">
          {tabs.map((id, i) => (
            <div key={id} className={styles.tabItem} data-active={id === target} role="presentation">
              <button
                id={`diff-tab-${id}`}
                role="tab"
                className={styles.tab}
                aria-selected={id === target}
                aria-controls="diff-panel"
                tabIndex={id === target ? 0 : -1}
                title={labels[id].title}
                onClick={() => openDiff(id)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                {labels[id].label}
              </button>
              <button className={styles.tabClose} aria-label={`Close ${labels[id].label}`} onClick={() => closeTab(id)}>
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <div className={styles.header}>
          <span className={styles.path} title={path} data-testid="diff-path">
            {relativePath(session.cwd, path)}
          </span>
          <div className={styles.views} role="group" aria-label="View">
            <button aria-pressed={view === 'diff'} onClick={() => setView('diff')}>
              Diff
            </button>
            <button aria-pressed={view === 'file'} onClick={() => setView('file')}>
              File
            </button>
          </div>
          <button className={styles.iconButton} aria-label="Close changes pane" title="Close (Esc)" onClick={closeDiff}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div ref={panelRef} id="diff-panel" className={styles.body} role="tabpanel" aria-labelledby={`diff-tab-${target}`} tabIndex={0}>
          {!change ? (
            <p className={styles.message}>This tool call is no longer available.</p>
          ) : view === 'file' ? (
            <FileView key={target} sessionKey={session.key} path={path} />
          ) : 'error' in change ? (
            <p className={styles.error} role="alert">
              {change.error}
            </p>
          ) : 'pending' in change ? (
            <p className={styles.message}>Waiting for the change…</p>
          ) : (
            <>
              {change.note && <p className={styles.cap}>{change.note}</p>}
              <DiffView key={target} lines={change.lines} />
            </>
          )}
        </div>
      </div>
    </aside>
  )
}

/** Tab label (file name, "name (2)" for later changes to the same file) and full-path tooltip. */
function tabLabels(session: SessionState, tabs: string[]): Record<string, { label: string; title: string }> {
  const seen = new Map<string, number>()
  const out: Record<string, { label: string; title: string }> = {}
  for (const id of tabs) {
    const run = findRun(session, id)
    const path = run ? changePath(run) : ''
    const n = (seen.get(path) ?? 0) + 1
    seen.set(path, n)
    const name = baseName(path) || 'change'
    out[id] = { label: n > 1 ? `${name} (${n})` : name, title: path }
  }
  return out
}
