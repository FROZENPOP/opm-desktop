import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePiStore, type SessionState } from '../../store'
import { sessionTitle, type AppActions } from './builtins'
import { Composer } from './composer'
import { NoticeStack } from './notice-stack'
import { notify } from './notices'
import { Transcript } from './transcript'
import styles from './conversation.module.css'

export type { AppActions } from './builtins'
export { SHORTCUTS } from './hotkeys'

/**
 * The header's title, the same one the sidebar shows. A click (or /rename with no name) edits it in place: Enter or
 * blur saves, Escape cancels, an empty name keeps the old one. Saving uses the store's renameSession, as the sidebar
 * does.
 */
function Title({ session, editing, setEditing }: { session: SessionState; editing: boolean; setEditing: (on: boolean) => void }): React.JSX.Element {
  const title = sessionTitle(session)
  const button = useRef<HTMLButtonElement>(null)
  const done = useRef(false)
  const refocus = useRef(false)
  useEffect(() => {
    if (editing) done.current = false
    else if (refocus.current) button.current?.focus()
    refocus.current = false
  }, [editing])

  const finish = (name: string | undefined, fromKey: boolean): void => {
    if (done.current) return
    done.current = true
    refocus.current = fromKey
    setEditing(false)
    const next = name?.trim()
    if (!next || next === title) return
    void usePiStore
      .getState()
      .renameSession(session.key, next)
      .then((r) => !r.ok && notify(`Couldn't rename: ${r.error}`))
  }

  if (editing)
    return (
      <input
        className={styles.titleInput}
        aria-label="Session name"
        defaultValue={title}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            finish(e.currentTarget.value, true)
          } else if (e.key === 'Escape') {
            e.preventDefault() // chat stops a run on any un-prevented window Esc
            finish(undefined, true)
          }
        }}
        onBlur={(e) => finish(e.currentTarget.value, false)}
      />
    )
  return (
    <button ref={button} type="button" className={styles.title} title="Rename" onClick={() => setEditing(true)}>
      {title}
    </button>
  )
}

export function Conversation({
  controls,
  voice,
  dialog,
  setPermissionLevel,
  app
}: {
  controls: ReactNode
  /** The shell's actions for the app's slash commands. */
  app?: AppActions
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
  const [renaming, setRenaming] = useState(false)

  // One tree for both screens, with the composer keyed in the same place, so sending the first message docks it
  // without remounting (focus, attachments and a pending send survive).
  return (
    <div className={styles.conversation} data-empty={empty || undefined}>
      {session && (
        <header className={styles.top}>
          <Title session={session} editing={renaming} setEditing={setRenaming} />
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
      <Composer key={session?.key} session={session} controls={controls} voice={voice} dialog={dialog} setPermissionLevel={setPermissionLevel} app={app} onRename={() => setRenaming(true)} />
      {empty && <div className={styles.below} />}
      <NoticeStack />
    </div>
  )
}
