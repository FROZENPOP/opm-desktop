import { usePiStore } from '../../store'
import { FolderChip } from './folder-chip'
import { ModelMenu } from './model-menu'
import styles from './controls.module.css'

/** Folder picker and the model and effort menu: one compact row at the composer's bottom-left. */
export function Controls(): React.JSX.Element {
  const key = usePiStore((s) => s.activeKey)
  return (
    <div className={styles.row}>
      <FolderChip />
      <ModelMenu key={key ?? ''} sessionKey={key} />
    </div>
  )
}
