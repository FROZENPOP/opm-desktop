import { useEffect, useState } from 'react'
import { connectPi } from '../store'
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

export function App(): React.JSX.Element {
  const narrow = useNarrow()
  const [layout, setLayout] = useState(initialSidebar)
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow)
    if (narrow) setLayout(becameNarrow)
  }
  const sidebarOpen = sidebarVisible(layout, narrow)

  useEffect(() => connectPi(), [])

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
    >
      {sidebarOpen && (
        <aside className={styles.sidebar} aria-label="Sessions">
          <FeatureBoundary name="Sidebar">
            <Sidebar />
          </FeatureBoundary>
        </aside>
      )}
      <main className={styles.center}>
        <FeatureBoundary name="Conversation">
          <Conversation
            controls={
              <FeatureBoundary name="Controls">
                <Controls />
              </FeatureBoundary>
            }
          />
        </FeatureBoundary>
      </main>
      <FeatureBoundary name="Diff pane">
        <DiffPane />
      </FeatureBoundary>
    </div>
  )
}
