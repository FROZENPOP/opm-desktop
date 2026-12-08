import { useRef } from 'react'
import { X } from 'lucide-react'
import { usePiStore } from '../store'
import { DiffPane } from '../features/diff'
import { ActivityPanel, ContextPanel, EnvironmentPanel } from '../features/panels'
import { usePendingApprovals } from '../features/permissions/pending'
import { FeatureBoundary } from './feature-boundary'
import { PANE_TABS, type PaneTab } from './pane-tabs'
import styles from './right-pane.module.css'

const LABELS: Record<PaneTab, string> = { changes: 'Changes', context: 'Context', environment: 'Environment', activity: 'Activity' }

// DiffPane sizes itself with --diff-width (and --pane-width once diff reads it): inside a tab it fills the tab.
const FILL = { '--diff-width': '100%', '--pane-width': '100%' } as React.CSSProperties

interface Props {
  open: boolean
  tab: PaneTab
  onTab: (tab: PaneTab) => void
  onClose: () => void
}

/** The right pane: a tab strip and every tab's panel, all kept mounted (inactive ones hidden). */
export function RightPane({ open, tab, onTab, onClose }: Props): React.JSX.Element {
  const activeKey = usePiStore((st) => st.activeKey)
  const hasDiff = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.diffTarget !== undefined : false))
  const pendingApprovals = usePendingApprovals()
  const tabRefs = useRef<Partial<Record<PaneTab, HTMLButtonElement | null>>>({})

  const onTabKey = (e: React.KeyboardEvent, i: number): void => {
    const n = PANE_TABS.length
    const next =
      e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1
    if (next < 0) return
    e.preventDefault()
    onTab(PANE_TABS[next])
    tabRefs.current[PANE_TABS[next]]?.focus()
  }

  return (
    <aside
      id="right-pane"
      className={styles.pane}
      aria-label="Right pane"
      hidden={!open}
      onKeyDown={(e) => {
        // Features handle their own Esc first (DiffPane closes the diff); otherwise Esc closes the pane, and is
        // prevented so the composer's window Esc doesn't also stop a run.
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        onClose()
      }}
    >
      <div className={styles.strip}>
        <div role="tablist" aria-label="Right pane" className={styles.tabs}>
          {PANE_TABS.map((t, i) => (
            <button
              key={t}
              ref={(el) => void (tabRefs.current[t] = el)}
              type="button"
              role="tab"
              id={`pane-tab-${t}`}
              aria-selected={tab === t}
              aria-controls={`pane-panel-${t}`}
              tabIndex={tab === t ? 0 : -1}
              className={styles.tab}
              onClick={() => onTab(t)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {LABELS[t]}
            </button>
          ))}
        </div>
        <button type="button" className={styles.close} aria-label="Close pane" title="Close pane (Ctrl+J)" onClick={onClose}>
          <X size={14} aria-hidden />
        </button>
      </div>
      {PANE_TABS.map((t) => (
        <div
          key={t}
          role="tabpanel"
          id={`pane-panel-${t}`}
          aria-labelledby={`pane-tab-${t}`}
          hidden={tab !== t}
          className={styles.panel}
          style={t === 'changes' ? FILL : undefined}
        >
          {t === 'changes' && (
            <>
              {!hasDiff && <p className={styles.empty}>Click an edit or write in the conversation to see its changes here.</p>}
              <FeatureBoundary name="Diff pane" resetKey={activeKey}>
                <DiffPane />
              </FeatureBoundary>
            </>
          )}
          {t === 'context' && (
            <FeatureBoundary name="Context" resetKey={activeKey}>
              <ContextPanel />
            </FeatureBoundary>
          )}
          {t === 'environment' && (
            <FeatureBoundary name="Environment" resetKey={activeKey}>
              <EnvironmentPanel />
            </FeatureBoundary>
          )}
          {t === 'activity' && (
            <FeatureBoundary name="Activity">
              <ActivityPanel pendingApprovals={pendingApprovals} />
            </FeatureBoundary>
          )}
        </div>
      ))}
    </aside>
  )
}
