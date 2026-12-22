import { APP_COMMANDS } from './builtins'
import { keyLabel } from '../../platform'
import { SHORTCUTS } from './hotkeys'
import { Modal } from './modal'
import styles from './dialogs.module.css'

/** /help and /hotkeys: the app's commands (the slash list's text) and every keyboard shortcut. */
export function HelpDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <Modal title="Commands and shortcuts" onClose={onClose}>
      <h3 className={styles.heading}>Commands</h3>
      <dl className={styles.pairs} aria-label="Commands">
        {APP_COMMANDS.map((c) => (
          <div key={c.name} className={styles.pair}>
            <dt className={styles.mono}>/{c.name}</dt>
            <dd>{c.description}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.muted}>Pi&apos;s own commands, prompt templates and skills follow these in the / list.</p>
      <h3 className={styles.heading}>Keyboard shortcuts</h3>
      <dl className={styles.pairs} aria-label="Keyboard shortcuts">
        {SHORTCUTS.map((s) => (
          <div key={s.keys} className={styles.pair}>
            <dt>
              <kbd className={styles.kbd}>{keyLabel(s.keys)}</kbd>
            </dt>
            <dd>{s.does}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}
