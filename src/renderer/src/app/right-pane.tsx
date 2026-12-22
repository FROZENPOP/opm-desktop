import { useEffect, useRef } from 'react'
import { ChevronRight, X } from 'lucide-react'
import { usePiStore } from '../store'
import { DiffPane } from '../features/diff'
import { useChangesSummary } from '../features/diff/summary'
import { ActivityPanel, ContextPanel, EnvironmentPanel } from '../features/panels'
import { useActivitySummary, useContextPercent, useEnvironmentSummary } from '../features/panels/summary'
import { usePendingApprovals } from '../features/permissions/pending'
import { keyLabel } from '../platform'
import { FeatureBoundary } from './feature-boundary'
import { PANE_SECTIONS, type OpenSections, type PaneSection } from './pane-sections'
import styles from './right-pane.module.css'

const LABELS: Record<PaneSection, string> = { changes: 'Changes', context: 'Context', environment: 'Environment', activity: 'Activity' }

// DiffPane sizes itself with --diff-width (and --pane-width once diff reads it): inside its section it fills the width.
const FILL = { '--diff-width': '100%', '--pane-width': '100%' } as React.CSSProperties

interface Props {
  open: boolean
  sections: OpenSections
  onToggle: (section: PaneSection) => void
  onClose: () => void
  /** Goes up each time Changes should scroll into view (an edit/write row was clicked). */
  reveal: number
}

/** The right pane: one scrolling column of collapsible sections, every body kept mounted (closed ones hidden). */
export function RightPane({ open, sections, onToggle, onClose, reveal }: Props): React.JSX.Element {
  const activeKey = usePiStore((st) => st.activeKey)
  const hasDiff = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.diffTarget !== undefined : false))
  const pendingApprovals = usePendingApprovals()
  const columnRef = useRef<HTMLDivElement>(null)
  const changesRef = useRef<HTMLElement>(null)
  const percent = useContextPercent()
  const p = percent === undefined ? undefined : Math.round(percent)
  const summaries = {
    changes: useChangesSummary(),
    // "53%" and a small bar; nothing until the Context panel has fetched the numbers.
    context: p !== undefined && (
      <>
        <span className={styles.meter} aria-hidden>
          <span style={{ width: `${Math.min(100, Math.max(0, p))}%` }} />
        </span>
        {p}%
      </>
    ),
    environment: useEnvironmentSummary(),
    activity: useActivitySummary()
  }

  // Only the column scrolls: scrollIntoView would also scroll the shell while the pane slides in.
  useEffect(() => {
    const column = columnRef.current
    if (reveal && column && changesRef.current) column.scrollTop = changesRef.current.offsetTop
  }, [reveal])

  return (
    <aside
      id="right-pane"
      className={styles.pane}
      aria-label="Details"
      hidden={!open}
      onKeyDown={(e) => {
        // Features handle their own Esc first (DiffPane closes the diff); otherwise Esc closes the pane, and is
        // prevented so the composer's window Esc doesn't also stop a run.
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        onClose()
      }}
    >
      <div className={styles.top}>
        <button type="button" className={styles.close} aria-label="Close pane" title={keyLabel('Close pane (Ctrl+J)')} onClick={onClose}>
          <X size={14} aria-hidden />
        </button>
      </div>
      <div ref={columnRef} className={styles.column}>
        {PANE_SECTIONS.map((s) => (
          <section key={s} ref={s === 'changes' ? changesRef : undefined} className={styles.section} data-section={s}>
            <h2 className={styles.heading}>
              <button
                type="button"
                id={`pane-head-${s}`}
                className={styles.header}
                aria-expanded={sections[s]}
                aria-controls={`pane-body-${s}`}
                aria-labelledby={`pane-title-${s}`}
                aria-describedby={`pane-summary-${s}`}
                onClick={() => onToggle(s)}
              >
                <ChevronRight size={14} className={styles.chevron} aria-hidden />
                <span id={`pane-title-${s}`} className={styles.title}>{LABELS[s]}</span>
                <span id={`pane-summary-${s}`} className={styles.summary} data-testid={`summary-${s}`}>
                  {summaries[s]}
                </span>
              </button>
            </h2>
            <div
              id={`pane-body-${s}`}
              role="region"
              aria-labelledby={`pane-title-${s}`}
              hidden={!sections[s]}
              className={styles.body}
              style={s === 'changes' ? FILL : undefined}
            >
              {s === 'changes' && (
                <>
                  {!hasDiff && <p className={styles.empty}>Click an edit or write in the conversation to see its changes here.</p>}
                  <FeatureBoundary name="Diff pane" resetKey={activeKey}>
                    <DiffPane />
                  </FeatureBoundary>
                </>
              )}
              {s === 'context' && (
                <FeatureBoundary name="Context" resetKey={activeKey}>
                  <ContextPanel />
                </FeatureBoundary>
              )}
              {s === 'environment' && (
                <FeatureBoundary name="Environment" resetKey={activeKey}>
                  <EnvironmentPanel />
                </FeatureBoundary>
              )}
              {s === 'activity' && (
                <FeatureBoundary name="Activity">
                  <ActivityPanel pendingApprovals={pendingApprovals} />
                </FeatureBoundary>
              )}
            </div>
          </section>
        ))}
      </div>
    </aside>
  )
}

