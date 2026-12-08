import { usePiStore } from '../../store'
import { FolderChip } from './folder-chip'
import { ModelPicker } from './model-picker'
import { ThinkingPicker } from './thinking-picker'
import styles from './controls.module.css'

/** Folder, model and thinking pickers: one compact row at the composer's bottom-left. */
export function Controls(): React.JSX.Element {
  const key = usePiStore((s) => s.activeKey)
  const model = usePiStore((s) => {
    const m = s.activeKey ? s.sessions[s.activeKey]?.model : undefined
    return m && `${m.provider}/${m.id}`
  })
  return (
    <div className={styles.row}>
      <FolderChip />
      <ModelPicker key={key ?? ''} sessionKey={key} />
      {key && <ThinkingPicker key={`${key} ${model ?? ''}`} sessionKey={key} />}
    </div>
  )
}
