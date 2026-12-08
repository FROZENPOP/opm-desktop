import { useEffect, useState } from 'react'
import { Folder } from 'lucide-react'
import { errorMessage, usePiStore } from '../../store'
import { Menu } from './menu'
import { folderName, recentFolders, rememberFolder } from './memory'
import styles from './controls.module.css'
import menuStyles from './menu.module.css'

const OTHER = '\0other'

/**
 * Where a new session runs. With no session: "Choose folder" opens the dialog, and a "Recent folders" menu
 * sits beside it. With a session open its folder is fixed: the chip's menu only starts new sessions.
 */
export function FolderChip(): React.JSX.Element {
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const opening = usePiStore((s) => s.opening)
  const openSession = usePiStore((s) => s.openSession)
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

  const others = recentFolders().filter((f) => f !== cwd)
  const menu = (name: string, label: string): React.JSX.Element => (
    <Menu
      name={name}
      label={label}
      title={cwd ?? 'Recent folders'}
      icon={cwd ? <Folder size={14} aria-hidden /> : undefined}
      disabled={opening !== undefined}
      items={[
        ...others.map((f) => ({ id: f, label: folderName(f), detail: f })),
        { id: OTHER, label: cwd ? 'New session in another folder…' : 'Choose another folder…' }
      ]}
      onSelect={(id) => void start(id === OTHER ? undefined : id)}
    />
  )
  return (
    <>
      {cwd ? (
        menu(`Folder: ${folderName(cwd)}`, folderName(cwd))
      ) : (
        <>
          <button
            type="button"
            className={menuStyles.button}
            title="Choose the folder a new session runs in"
            disabled={opening !== undefined}
            onClick={() => void start()}
          >
            <Folder size={14} aria-hidden />
            <span className={menuStyles.label}>Choose folder</span>
          </button>
          {others.length > 0 && menu('Recent folders', '')}
        </>
      )}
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
