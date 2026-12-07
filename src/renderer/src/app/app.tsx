import { useEffect, useState } from 'react'
import { connectPi } from '../store'
import { Sidebar } from '../features/sidebar'
import { Conversation } from '../features/chat'
import { Controls } from '../features/controls'
import { DiffPane } from '../features/diff'
import styles from './app.module.css'

export function App(): React.JSX.Element {
  const [sidebarOpen, setSidebarOpen] = useState(true)

  useEffect(() => connectPi(), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setSidebarOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className={styles.shell} data-sidebar={sidebarOpen ? 'open' : 'closed'}>
      {sidebarOpen && (
        <aside className={styles.sidebar} aria-label="Sessions">
          <Sidebar />
        </aside>
      )}
      <main className={styles.center}>
        <Conversation controls={<Controls />} />
      </main>
      <DiffPane />
    </div>
  )
}
