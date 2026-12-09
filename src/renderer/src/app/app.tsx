import { useCallback, useEffect, useRef, useState } from 'react'
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings } from 'lucide-react'
import { connectPi, usePiStore } from '../store'
import { Sidebar } from '../features/sidebar'
import { Conversation } from '../features/chat'
import { Controls } from '../features/controls'
import { ExtensionUiCard, ExtensionUiHost, PermissionPicker } from '../features/permissions'
import { VoiceButton } from '../features/voice'
import { SettingsDialog } from '../features/settings'
import { handleShellKey } from './shortcuts'
import { FeatureBoundary } from './feature-boundary'
import { RightPane } from './right-pane'
import { rememberedTab, rememberTab, type PaneTab } from './pane-tabs'
import { becameNarrow, CROWDED_QUERY, initialSidebar, NARROW_QUERY, openSidebar, sidebarVisible, toggleSidebar } from './sidebar-layout'
import styles from './app.module.css'

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = (): void => setMatches(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return matches
}

// Narrow windows with the right pane open: the conversation takes no space and can't be seen or focused, but stays
// mounted so a running stream, the composer draft and the transcript's scroll position survive.
const HIDDEN_KEEP_MOUNTED: React.CSSProperties = { visibility: 'hidden', position: 'absolute', inset: 0 }

export function App(): React.JSX.Element {
  const narrow = useMedia(NARROW_QUERY)
  const crowded = useMedia(CROWDED_QUERY)
  const [layout, setLayout] = useState(initialSidebar)
  const activeKey = usePiStore((st) => st.activeKey)
  const diffTarget = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.diffTarget : undefined))
  const diffRequest = usePiStore((st) => st.diffRequest)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const asideRef = useRef<HTMLElement>(null)
  const paneToggleRef = useRef<HTMLButtonElement>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const openSettings = useCallback((): void => setSettingsOpen(true), [])

  // The right pane: open or closed, and its tab (remembered across launches).
  const [pane, setPane] = useState(() => ({ open: false, tab: rememberedTab() }))
  const selectTab = (tab: PaneTab): void => {
    rememberTab(tab)
    setPane((p) => ({ ...p, tab }))
  }
  const closePane = useCallback((): void => {
    setPane((p) => ({ ...p, open: false }))
    usePiStore.getState().closeDiff()
  }, [])
  const paneOpen = pane.open
  const togglePane = useCallback(
    (): void => (paneOpen ? closePane() : setPane((p) => ({ ...p, open: true }))),
    [paneOpen, closePane]
  )
  // Every openDiff call (diffRequest goes up, also for the file already shown) opens the pane on Changes. The diff
  // closing from inside the Changes tab (its last file tab, its Esc) closes the pane, as the diff pane did on its own
  // before tabs.
  const [seen, setSeen] = useState({ key: activeKey, target: diffTarget, request: diffRequest })
  if (seen.key !== activeKey || seen.target !== diffTarget || seen.request !== diffRequest) {
    setSeen({ key: activeKey, target: diffTarget, request: diffRequest })
    if (seen.request !== diffRequest) {
      rememberTab('changes')
      setPane({ open: true, tab: 'changes' })
    } else if (seen.key === activeKey && diffTarget === undefined && pane.tab === 'changes') {
      setPane((p) => ({ ...p, open: false }))
    }
  }

  // Compact: the sidebar is an overlay behind a top-bar toggle. On narrow windows always; on crowded ones while the
  // right pane is open, so the conversation keeps at least 420 px beside the pane.
  const compact = narrow || (crowded && pane.open)
  const [wasCompact, setWasCompact] = useState(compact)
  if (compact !== wasCompact) {
    setWasCompact(compact)
    if (compact) setLayout(becameNarrow)
  }
  const sidebarOpen = sidebarVisible(layout, compact)
  const overlayOpen = compact && sidebarOpen

  // Closing the pane while focus is inside it (close button, Esc) puts focus on the pane toggle.
  const wasPaneOpen = useRef(false)
  useEffect(() => {
    const active = document.activeElement
    if (wasPaneOpen.current && !pane.open && (!active || active === document.body || document.getElementById('right-pane')?.contains(active))) {
      paneToggleRef.current?.focus()
    }
    wasPaneOpen.current = pane.open
  }, [pane.open])

  useEffect(() => connectPi(), [])

  // A clicked done notification brings its session forward (main has already shown and focused the window).
  useEffect(
    () =>
      window.pi.onFocusSession?.((key) => {
        const st = usePiStore.getState()
        if (st.sessions[key]) st.setActive(key)
      }),
    []
  )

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
    } else if (!overlayOpen && wasOverlayOpen.current && compact) {
      toggleRef.current?.focus()
    }
    wasOverlayOpen.current = overlayOpen
  }, [overlayOpen, compact])

  // Ctrl+K: open the sidebar (or the overlay) if needed, then focus its search field. Declared after the overlay's
  // focus effect so it wins when both run in the same commit.
  const [searchRequest, setSearchRequest] = useState(0)
  const focusSearch = useCallback((): void => {
    setLayout((l) => openSidebar(l, compact))
    setSearchRequest((n) => n + 1)
  }, [compact])
  useEffect(() => {
    if (searchRequest) asideRef.current?.querySelector<HTMLElement>('[role="searchbox"]')?.focus()
  }, [searchRequest])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void =>
      handleShellKey(
        e,
        () => setLayout((l) => toggleSidebar(l, compact)),
        togglePane,
        openSettings,
        focusSearch
      )
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compact, togglePane, openSettings, focusSearch])

  const paneToggle = (
    <button
      ref={paneToggleRef}
      type="button"
      className={styles.toggle}
      aria-label={pane.open ? 'Hide right pane' : 'Show right pane'}
      aria-expanded={pane.open}
      aria-controls="right-pane"
      title="Right pane (Ctrl+J)"
      onClick={togglePane}
    >
      {pane.open ? <PanelRightClose size={16} aria-hidden /> : <PanelRightOpen size={16} aria-hidden />}
    </button>
  )
  const settingsButton = (
    <button
      type="button"
      className={styles.toggle}
      aria-label="Settings"
      aria-haspopup="dialog"
      title="Settings (Ctrl+,)"
      onClick={openSettings}
    >
      <Settings size={16} aria-hidden />
    </button>
  )

  return (
    <div
      className={styles.shell}
      data-sidebar={sidebarOpen ? 'open' : 'closed'}
      data-layout={narrow ? 'narrow' : compact ? 'compact' : 'wide'}
      data-pane={pane.open ? 'open' : 'closed'}
    >
      {compact && (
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
          <span className={styles.spacer} />
          {settingsButton}
          {paneToggle}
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
        <main className={styles.center} style={narrow && pane.open ? HIDDEN_KEEP_MOUNTED : undefined}>
          <FeatureBoundary name="Conversation" resetKey={activeKey}>
            <Conversation
              controls={
                <>
                  <FeatureBoundary name="Controls" resetKey={activeKey}>
                    <Controls />
                  </FeatureBoundary>
                  <FeatureBoundary name="Permission level" resetKey={activeKey}>
                    <PermissionPicker />
                  </FeatureBoundary>
                </>
              }
              voice={(insert) => (
                <FeatureBoundary name="Voice" resetKey={activeKey}>
                  <VoiceButton onTranscript={insert} />
                </FeatureBoundary>
              )}
              dialog={
                <FeatureBoundary name="Dialog" resetKey={activeKey}>
                  <ExtensionUiCard />
                </FeatureBoundary>
              }
            />
          </FeatureBoundary>
        </main>
        <RightPane open={pane.open} tab={pane.tab} onTab={selectTab} onClose={closePane} />
        {!compact && (
          // Wide windows: a slim rail on the right edge holds the pane toggle, so it never covers a feature.
          <div className={styles.rail}>
            {paneToggle}
            {settingsButton}
          </div>
        )}
      </div>
      {/* Extension dialogs and toasts: mounted once, for every session. */}
      <FeatureBoundary name="Extension dialogs">
        <ExtensionUiHost />
      </FeatureBoundary>
      {settingsOpen && (
        <FeatureBoundary name="Settings">
          <SettingsDialog onClose={() => setSettingsOpen(false)} />
        </FeatureBoundary>
      )}
    </div>
  )
}

