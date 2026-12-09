import type { ReactNode } from 'react'
import { usePiStore } from '../../store'
import { Composer } from './composer'
import { Transcript } from './transcript'
import styles from './conversation.module.css'

export function Conversation({
  controls,
  voice,
  dialog,
  setPermissionLevel
}: {
  controls: ReactNode
  /** The active session's extension dialog (an approval card), shown directly above the composer box. */
  dialog?: ReactNode
  /** Rendered in the composer's tool row; `insert` puts text at the caret (with a space if needed) and focuses the box. */
  voice?: (insert: (text: string) => void) => ReactNode
  /** The permission chip's setter; `/permissions <level>` typed in the composer goes through it. */
  setPermissionLevel?: (level: string) => false | Promise<string | undefined>
}): React.JSX.Element {
  const session = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey] : undefined))
  const globalError = usePiStore((s) => s.error)
  const empty = !session || session.messages.length === 0

  const error = session?.error ?? globalError

  // One tree for both screens, with the composer keyed in the same place, so sending the first message docks it
  // without remounting (focus, attachments and a pending send survive).
  return (
    <div className={styles.conversation} data-empty={empty || undefined}>
      {session && (
        <header className={styles.top}>
          <span className={styles.title}>{session.name ?? 'New session'}</span>
          <span className={styles.folder} data-testid="session-folder" title={session.cwd}>
            {session.cwd}
          </span>
        </header>
      )}
      {empty ? (
        <div className={styles.empty}>
          {error && (
            <pre role="alert" className={styles.error}>
              {error}
            </pre>
          )}
          <h1 className={styles.ask}>What should we work on?</h1>
        </div>
      ) : (
        <Transcript session={session} />
      )}
      {session && !empty && globalError && (
        <pre role="alert" className={styles.error}>
          {globalError}
        </pre>
      )}
      {/* Keyed: draft, attachments and refusals belong to one session and never carry over to another. */}
      <Composer key={session?.key} session={session} controls={controls} voice={voice} dialog={dialog} setPermissionLevel={setPermissionLevel} />
      {empty && <div className={styles.below} />}
    </div>
  )
}
