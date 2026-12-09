import { useEffect } from 'react'
import { usePiStore } from '../../store'
import { FolderChip } from './folder-chip'
import { ModelMenu } from './model-menu'
import { recentFolders } from './memory'
import styles from './controls.module.css'

/**
 * The model and effort chip, a row item on the composer's right; on the new-session screen also the folder chip,
 * placed just under the composer box. With no session, Pi starts in the most recent folder so the model menu works
 * before the first message.
 */
export function Controls(): React.JSX.Element {
  const key = usePiStore((s) => s.activeKey)
  const newScreen = usePiStore((s) => !s.activeKey || s.sessions[s.activeKey]?.messages.length === 0)

  useEffect(() => {
    const st = usePiStore.getState()
    const folder = recentFolders()[0]
    if (!st.activeKey && !st.opening && folder) void st.openSession({ cwd: folder })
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
