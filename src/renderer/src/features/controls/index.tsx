import { useEffect, useReducer } from 'react'
import { usePiStore } from '../../store'
import { FolderChip } from './folder-chip'
import { ModelMenu } from './model-menu'
import { forgetFolder, recentFolders } from './memory'
import styles from './controls.module.css'

/** What main says when the folder to open is not there (src/main/ipc.ts). */
const GONE = 'Folder does not exist.'

/**
 * The model and thinking-level chip, a row item on the composer's right; on the new-session screen also the folder chip,
 * placed just under the composer box. With no session, Pi starts in the most recent folder so the model menu works
 * before the first message.
 */
export function Controls(): React.JSX.Element {
  const key = usePiStore((s) => s.activeKey)
  const newScreen = usePiStore((s) => !s.activeKey || s.sessions[s.activeKey]?.messages.length === 0)

  const [, forgot] = useReducer((n: number) => n + 1, 0)

  // Once per app run (the store remembers), and only with no session open. A folder that is gone leaves Recent
  // folders, so the next launch starts in the first-run state instead of failing again.
  useEffect(() => {
    const folder = recentFolders()[0]
    if (!folder) return
    void usePiStore
      .getState()
      .startAtLaunch(folder)
      .then((failed) => {
        if (failed?.error !== GONE) return
        forgetFolder(folder)
        forgot()
      })
  }, [])

  return (
    <>
      {newScreen && (
        <div className={styles.folder} data-drop="down">
          <FolderChip />
        </div>
      )}
      <div className={styles.model}>
        <ModelMenu key={key ?? ''} sessionKey={key} />
      </div>
    </>
  )
}
