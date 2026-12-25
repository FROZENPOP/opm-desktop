import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanelLeft, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings } from 'lucide-react'
import { connectPi, usePiStore } from '../store'
import { Sidebar } from '../features/sidebar'
import { connectChanges, isArchiving } from '../features/sidebar/archive'
import { Conversation, type AppActions } from '../features/chat'
import { Controls } from '../features/controls'
import { openModelMenu } from '../features/controls/open-request'
import { ExtensionUiCard, ExtensionUiHost, PermissionPicker } from '../features/permissions'
import { applyLevelText } from '../features/permissions/level'
import { PairRequestHost } from '../features/remote'
import { VoiceButton } from '../features/voice'
import { SettingsDialog } from '../features/settings'
import { keyLabel } from '../platform'
import { handleShellKey, newSession } from './shortcuts'
import { FeatureBoundary } from './feature-boundary'
import { RightPane } from './right-pane'
import { rememberedSections, rememberSections, type PaneSection } from './pane-sections'
import { ResizeHandle } from './resize-handle'
import {
  becameNarrow,
  CROWDED_QUERY,
  fitWidths,
  initialSidebar,
  NARROW_QUERY,
  openSidebar,
  PANE_DEFAULT,
  PANE_MIN,
  rememberedLayout,
  rememberLayout,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  sidebarVisible,
  toggleSidebar,
  type Widths
} from './sidebar-layout'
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

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return width
}

// Narrow windows with the right pane open: the conversation takes no space and can't be seen or focused, but stays
// mounted so a running stream, the composer draft and the transcript's scroll position survive.
const HIDDEN_KEEP_MOUNTED: React.CSSProperties = { visibility: 'hidden', position: 'absolute', inset: 0 }

export function App(): React.JSX.Element {
  const narrow = useMedia(NARROW_QUERY)
  const crowded = useMedia(CROWDED_QUERY)
  const windowWidth = useWindowWidth()
  // The wide sidebar's open/closed choice and both column widths survive restarts.
  const [remembered] = useState(rememberedLayout)
  const [layout, setLayout] = useState(() => ({ ...initialSidebar, wideOpen: remembered.open }))
  const [widths, setWidths] = useState<Widths>(() => ({ sidebar: remembered.sidebar, pane: remembered.pane }))
  // Saved once a drag ends, not on every pointer move.
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    if (!dragging) rememberLayout({ open: layout.wideOpen, ...widths })
  }, [layout.wideOpen, widths, dragging])
  const resize = (side: keyof Widths) => (width: number, live?: boolean) => {
    setDragging(live === true)
    setWidths((w) => ({ ...w, [side]: width }))
  }
  const activeKey = usePiStore((st) => st.activeKey)
  const diffRequest = usePiStore((st) => st.diffRequest)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const asideRef = useRef<HTMLElement>(null)
  const paneToggleRef = useRef<HTMLButtonElement>(null)
  // Settings: closed, or open (focused on the Instructions box for /instructions).
  const [settings, setSettings] = useState<{ focus?: 'instructions' }>()
  const openSettings = useCallback((): void => setSettings({}), [])

  // The right pane: open or closed, and which sections are open (remembered across launches).
  const [pane, setPane] = useState(() => ({ open: false, sections: rememberedSections(), reveal: 0 }))
  const toggleSection = (section: PaneSection): void =>
    setPane((p) => {
      const sections = { ...p.sections, [section]: !p.sections[section] }
      rememberSections(sections)
      return { ...p, sections }
    })
  const closePane = useCallback((): void => {
    setPane((p) => ({ ...p, open: false }))
    usePiStore.getState().closeDiff()
  }, [])
  const paneOpen = pane.open
  const togglePane = useCallback(
    (): void => (paneOpen ? closePane() : setPane((p) => ({ ...p, open: true }))),
    [paneOpen, closePane]
  )
  // Every openDiff call (diffRequest goes up, also for the file already shown) opens the pane and its Changes section
  // and scrolls Changes into view.
  const [seenRequest, setSeenRequest] = useState(diffRequest)
  if (seenRequest !== diffRequest) {
    setSeenRequest(diffRequest)
    const sections = { ...pane.sections, changes: true }
    rememberSections(sections)
    setPane({ open: true, sections, reveal: pane.reveal + 1 })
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
  // The drawn widths: the stored ones, clamped to what fits this window.
  const fit = fitWidths(widths, windowWidth, { wide: !compact, sidebarOpen, paneOpen: pane.open })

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
  useEffect(() => connectChanges(), [])

  // A clicked done notification brings its session forward (main has already shown and focused the window).
  useEffect(
    () =>
      window.pi.onFocusSession?.((key) => {
        const st = usePiStore.getState()
        if (st.sessions[key]) st.setActive(key)
      }),
    []
  )

  // The overlay closes once a session is picked or a new one starts opening (sidebar rows and "New session"). It stays
  // when the owner archives the session in front: the line with Undo is in it.
  useEffect(
    () =>
      usePiStore.subscribe((st, prev) => {
        if (st.activeKey === undefined && isArchiving()) return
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

  // The shell's side of the composer's app commands (/new, /model, /resume, /session, /settings, /theme, /quit).
  const appActions = useMemo<AppActions>(
    () => ({
      newSession,
      openModelMenu,
      focusSearch,
      showSession: () =>
        setPane((p) => {
          const sections = { ...p.sections, context: true, environment: true }
          rememberSections(sections)
          return { ...p, open: true, sections }
        }),
      openSettings: (focus) => setSettings(focus ? { focus } : {}),
      setTheme: async (mode) => {
        if (!window.pi.setTheme) throw new Error("Theme settings aren't available in this build.")
        await window.pi.setTheme(mode)
      },
      quit: () => void window.pi.quit?.()
    }),
    [focusSearch]
  )

  const paneToggle = (
    <button
      ref={paneToggleRef}
      type="button"
      className={styles.toggle}
      aria-label={pane.open ? 'Hide right pane' : 'Show right pane'}
      aria-expanded={pane.open}
      aria-controls="right-pane"
      title={keyLabel('Right pane (Ctrl+J)')}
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
      title={keyLabel('Settings (Ctrl+,)')}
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
      style={{ '--sidebar-width': `${fit.sidebar}px`, '--diff-width': `${fit.pane}px` } as React.CSSProperties}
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
            title={keyLabel('Sessions (Ctrl+B)')}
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
        {!compact && (
          // Wide windows: the sessions toggle at the top-left corner, over the sidebar's empty head row when it is
          // open and over a slim rail when it is closed, so it stays in one place (and keeps focus) either way.
          <button
            type="button"
            className={`${styles.toggle} ${styles.corner}`}
            aria-label={sidebarOpen ? 'Hide sessions' : 'Show sessions'}
            aria-expanded={sidebarOpen}
            aria-controls="sessions-sidebar"
            title={keyLabel('Sessions (Ctrl+B)')}
            onClick={() => setLayout((l) => toggleSidebar(l, false))}
          >
            <PanelLeft size={16} aria-hidden />
          </button>
        )}
        {!compact && !sidebarOpen && <div className={styles.leftRail} />}
        {sidebarOpen && (
          <aside ref={asideRef} id="sessions-sidebar" tabIndex={-1} className={styles.sidebar} aria-label="Sessions">
            {!compact && <div className={styles.sidebarHead} />}
            <div className={styles.sidebarBody}>
              <FeatureBoundary name="Sidebar">
                <Sidebar />
              </FeatureBoundary>
            </div>
          </aside>
        )}
        {sidebarOpen && !compact && (
          <ResizeHandle
            label="Resize sessions sidebar"
            controls="sessions-sidebar"
            value={fit.sidebar}
            min={SIDEBAR_MIN}
            max={fit.sidebarMax}
            dir={1}
            onChange={resize('sidebar')}
            onReset={() => setWidths((w) => ({ ...w, sidebar: SIDEBAR_DEFAULT }))}
          />
        )}
        <main className={styles.center} style={narrow && pane.open ? HIDDEN_KEEP_MOUNTED : undefined}>
          <FeatureBoundary name="Conversation" resetKey={activeKey}>
            <Conversation
              setPermissionLevel={applyLevelText}
              app={appActions}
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
        {pane.open && !narrow && (
          <ResizeHandle
            label="Resize right pane"
            controls="right-pane"
            value={fit.pane}
            min={PANE_MIN}
            max={fit.paneMax}
            dir={-1}
            onChange={resize('pane')}
            onReset={() => setWidths((w) => ({ ...w, pane: PANE_DEFAULT }))}
          />
        )}
        <RightPane open={pane.open} sections={pane.sections} onToggle={toggleSection} onClose={closePane} reveal={pane.reveal} />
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
      {settings && (
        <FeatureBoundary name="Settings">
          <SettingsDialog focus={settings.focus} onClose={() => setSettings(undefined)} />
        </FeatureBoundary>
      )}
      {/* A phone asking to pair (remote control): over everything else. */}
      <FeatureBoundary name="Pairing">
        <PairRequestHost />
      </FeatureBoundary>
    </div>
  )
}

