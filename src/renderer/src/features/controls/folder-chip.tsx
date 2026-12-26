import { useEffect, useRef, useState } from 'react'
import { Folder } from 'lucide-react'
import { errorMessage, UNKNOWN_FOLDER, usePiStore } from '../../store'
import { visiblePath, visibleText } from '../../visible-text'
import { Menu } from './menu'
import { folderName, recentFolders, rememberFolder, shortPath } from './memory'
import styles from './controls.module.css'
import menuStyles from './menu.module.css'

const OTHER = '\0other'

/**
 * Where the new session runs (shown on the new-session screen only). With no session: "Choose folder" opens the
 * dialog, and a "Recent folders" menu sits beside it. With an empty session open, picking a folder moves it: the
 * store closes the unused Pi and starts one there.
 */
export function FolderChip(): React.JSX.Element {
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const unknown = usePiStore((s) => s.activeKey !== undefined && s.sessions[s.activeKey] !== undefined) && cwd === undefined
  const opening = usePiStore((s) => s.opening)
  const openSession = usePiStore((s) => s.openSession)
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const wrap = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (cwd) rememberFolder(cwd)
  }, [cwd])

  // One pick-then-open at a time: a double click or a second pick while Pi starts must not start a second Pi.
  const start = async (folder?: string): Promise<void> => {
    if (busy.current || usePiStore.getState().opening) return
    busy.current = true
    setError(undefined)
    // The buttons are disabled and then replaced while Pi starts: give focus back to the chip afterwards.
    const hadFocus = wrap.current?.contains(document.activeElement) ?? false
    try {
      if (!folder) folder = (await window.pi.pickFolder()) ?? undefined
      if (folder && !usePiStore.getState().opening) await openSession({ cwd: folder })
      if (hadFocus && document.activeElement === document.body) wrap.current?.querySelector('button')?.focus()
    } catch (e) {
      setError(`Couldn't open the folder dialog: ${errorMessage(e)}`)
    } finally {
      busy.current = false
    }
  }

  const others = recentFolders().filter((f) => f !== cwd)
  const menu = (name: string, label: string): React.JSX.Element => (
    <Menu
      name={name}
      label={label}
      title={cwd === undefined ? name : visiblePath(cwd)}
      icon={cwd ? <Folder size={14} aria-hidden /> : undefined}
      disabled={opening !== undefined}
      items={[
        ...others.map((f) => ({ id: f, label: visiblePath(folderName(f)), detail: visiblePath(shortPath(f)), title: visiblePath(f) })),
        { id: OTHER, label: 'Choose another folder…' }
      ]}
      onSelect={(id) => void start(id === OTHER ? undefined : id)}
    />
  )
  return (
    <span ref={wrap} className={styles.contents}>
      {cwd ? (
        menu(`Folder: ${visibleText(folderName(cwd))}`, visiblePath(folderName(cwd)))
      ) : unknown ? (
        menu(UNKNOWN_FOLDER, UNKNOWN_FOLDER)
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
    </span>
  )
}
