import { useEffect, useRef, useState } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { connectPi, usePiStore } from '../store'
import { Sidebar } from '../features/sidebar'
import { Conversation } from '../features/chat'
import { Controls } from '../features/controls'
import { DiffPane } from '../features/diff'
import { handleShellKey } from './shortcuts'
import { FeatureBoundary } from './feature-boundary'
import { becameNarrow, initialSidebar, NARROW_QUERY, sidebarVisible, toggleSidebar } from './sidebar-layout'
import styles from './app.module.css'

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY)
    const onChange = (): void => setNarrow(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return narrow
}

// Narrow windows with a diff open: the conversation takes no space and can't be seen or focused, but stays mounted
// so a running stream, the composer draft and the transcript's scroll position survive.
const HIDDEN_KEEP_MOUNTED: React.CSSProperties = { visibility: 'hidden', position: 'absolute', inset: 0 }

// The pane's width in the narrow layout. features/diff reads --pane-width; --diff-width covers it until then.
const NARROW_PANE = { '--pane-width': '100%', '--diff-width': '100%' } as React.CSSProperties

export function App(): React.JSX.Element {
  const narrow = useNarrow()
  const [layout, setLayout] = useState(initialSidebar)
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow)
    if (narrow) setLayout(becameNarrow)
  }
  const sidebarOpen = sidebarVisible(layout, narrow)
  const overlayOpen = narrow && sidebarOpen
  const activeKey = usePiStore((st) => st.activeKey)
  const diffOpen = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.diffTarget !== undefined : false))
  const toggleRef = useRef<HTMLButtonElement>(null)
  const asideRef = useRef<HTMLElement>(null)

  useEffect(() => connectPi(), [])

  // The overlay closes once a session is picked or a new one starts opening (sidebar rows and "New session").
  useEffect(
    () =>
      usePiStore.subscribe((st, prev) => {
        if (st.activeKey !== prev.activeKey || (st.opening && !prev.opening)) setLayout((l) => ({ ...l, narrowOpen: false }))
      }),
    []
  )

  // Esc closes the overlay. On document, so the sidebar's own Esc handlers (rename, menus) run first, and
  // preventDefault so chat's window-level Esc doesn't also abort a run.
  useEffect(() => {
    if (!overlayOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setLayout((l) => ({ ...l, narrowOpen: false }))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [overlayOpen])

  // Focus moves into the overlay when it opens and back to the toggle when it closes.
  const wasOverlayOpen = useRef(false)
  useEffect(() => {
    if (overlayOpen && !wasOverlayOpen.current) {
      const aside = asideRef.current
      ;(aside?.querySelector<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])') ?? aside)?.focus()
    } else if (!overlayOpen && wasOverlayOpen.current && narrow) {
      toggleRef.current?.focus()
    }
    wasOverlayOpen.current = overlayOpen
  }, [overlayOpen, narrow])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => handleShellKey(e, () => setLayout((l) => toggleSidebar(l, narrow)))
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow])

  return (
    <div
      className={styles.shell}
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-layout={narrow ? 'narrow' : 'wide'}
      data-diff={diffOpen ? 'open' : 'closed'}
    >
      {narrow && (
        // One full-width bar for shell chrome; every column sits in the row below, so no feature renders under it.
        <div className={styles.topbar} data-testid="shell-topbar">
          <button
            ref={toggleRef}
            type="button"
            className={styles.toggle}
            aria-label={overlayOpen ? 'Hide sessions' : 'Show sessions'}
            aria-expanded={overlayOpen}
            aria-controls="sessions-sidebar"
            title="Sessions (Ctrl+B)"
            onClick={() => setLayout((l) => toggleSidebar(l, true))}
          >
            {overlayOpen ? <PanelLeftClose size={16} aria-hidden /> : <PanelLeftOpen size={16} aria-hidden />}
          </button>
        </div>
      )}
      <div className={styles.columns}>
        {sidebarOpen && (
          <aside ref={asideRef} id="sessions-sidebar" tabIndex={-1} className={styles.sidebar} aria-label="Sessions">
            <FeatureBoundary name="Sidebar">
              <Sidebar />
            </FeatureBoundary>
          </aside>
        )}
        <main className={styles.center} style={narrow && diffOpen ? HIDDEN_KEEP_MOUNTED : undefined}>
          <FeatureBoundary name="Conversation" resetKey={activeKey}>
            <Conversation
              controls={
                <FeatureBoundary name="Controls" resetKey={activeKey}>
                  <Controls />
                </FeatureBoundary>
              }
            />
          </FeatureBoundary>
        </main>
        <div className={styles.pane} data-testid="pane-wrapper" style={narrow ? NARROW_PANE : undefined}>
          <FeatureBoundary name="Diff pane" resetKey={activeKey}>
            <DiffPane />
          </FeatureBoundary>
        </div>
      </div>
    </div>
  )
}
