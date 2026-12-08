import { useEffect, useState } from 'react'
import { Folder } from 'lucide-react'
import { errorMessage, usePiStore } from '../../store'
import { Menu } from './menu'
import { folderName, recentFolders, rememberFolder } from './memory'
import styles from './controls.module.css'

const OTHER = '\0other'

/** Where a new session runs. With a session open its folder is fixed and the menu only starts new sessions. */
export function FolderChip(): React.JSX.Element {
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const opening = usePiStore((s) => s.opening)
  const openSession = usePiStore((s) => s.openSession)
  const [recent, setRecent] = useState<string[]>([])
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (cwd) rememberFolder(cwd)
  }, [cwd])

  const start = async (folder?: string): Promise<void> => {
    setError(undefined)
    if (!folder) {
      try {
        folder = (await window.pi.pickFolder()) ?? undefined
      } catch (e) {
        setError(`Couldn't open the folder dialog: ${errorMessage(e)}`)
        return
      }
    }
    if (folder) await openSession({ cwd: folder })
  }

  const others = recent.filter((f) => f !== cwd)
  return (
    <>
      <Menu
        name={cwd ? `Folder: ${folderName(cwd)}` : 'Choose folder'}
        label={cwd ? folderName(cwd) : 'Choose folder'}
        title={cwd ?? 'Choose the folder a new session runs in'}
        icon={<Folder size={14} aria-hidden />}
        disabled={opening !== undefined}
        items={[
          ...others.map((f) => ({ id: f, label: folderName(f), detail: f })),
          { id: OTHER, label: cwd ? 'New session in another folder…' : 'Choose another folder…' }
        ]}
        onOpen={() => {
          const r = recentFolders()
          setRecent(r)
          // Nothing to offer but the dialog: go straight to it.
          if (!cwd && r.length === 0) {
            void start()
            return false
          }
          return true
        }}
        onSelect={(id) => void start(id === OTHER ? undefined : id)}
      />
      {opening && (
        <span role="status" className={styles.note}>
          Starting Pi…
        </span>
      )}
      {error && (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      )}
    </>
  )
}
