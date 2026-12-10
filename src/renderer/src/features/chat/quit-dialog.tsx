import { Modal } from './modal'
import styles from './dialogs.module.css'

/** /quit and /exit while sessions are running. */
export function QuitDialog({ running, onQuit, onClose }: { running: number; onQuit: () => void; onClose: () => void }): React.JSX.Element {
  return (
    <Modal title="Quit OPM Desktop?" onClose={onClose} alert>
      <p className={styles.text}>{`Pi is still working in ${running} ${running === 1 ? 'session' : 'sessions'}. Quit anyway?`}</p>
      <div className={styles.buttons}>
        <button type="button" className={styles.danger} onClick={onQuit}>
          Quit
        </button>
        <button type="button" className={styles.button} autoFocus onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  )
}
