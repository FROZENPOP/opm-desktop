import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SessionKey } from '../../../../shared/ipc'
import { UNKNOWN_FOLDER, usePiStore } from '../../store'
import { VisiblePath } from '../../visible-path'
import { visiblePath } from '../../visible-text'
import { sessionTitle, type AppActions } from './builtins'
import { Composer, type ComposerSession } from './composer'
import { GoneLines } from './gone-lines'
import { NoticeStack } from './notice-stack'
import { notify } from './notices'
import { placeOf } from './returns'
import { Transcript } from './transcript'
import styles from './conversation.module.css'

export type { AppActions } from './builtins'

/**
 * The header's title, the same one the sidebar shows, as a field that edits in place: a click (or /rename with no
 * name) puts the caret in it; Enter or leaving it saves, Escape puts the old title back, an empty name keeps the old
 * one. Saving uses the store's renameSession, as the sidebar does.
 */
function Title({ sessionKey, editRequest }: { sessionKey: SessionKey; editRequest: number }): React.JSX.Element {
  const title = usePiStore((st) => (st.sessions[sessionKey] ? sessionTitle(st.sessions[sessionKey]) : ''))
  // The text being typed; undefined while the field just shows the title.
  const [draft, setDraft] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!editRequest) return
    input.current?.focus()
    input.current?.select()
  }, [editRequest])

  const save = (): void => {
    const name = draft?.trim()
    setDraft(undefined)
    if (!name || name === title) return
    void usePiStore
      .getState()
      .renameSession(sessionKey, name)
      .then((r) => !r.ok && notify(`Couldn't rename: ${r.error}`))
  }

  // The input sits over a hidden copy of its text, which sizes it (and keeps the title in the header's text).
  return (
    <span className={styles.titleWrap}>
      <span className={styles.sizer} aria-hidden>
        {draft ?? title}
      </span>
      <input
        ref={input}
        className={styles.title}
        aria-label="Session name"
        title="Rename"
        size={1} // no intrinsic width: the sizer sets it
        spellCheck={false}
        value={draft ?? title}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            save()
          } else if (e.key === 'Escape') {
            e.preventDefault() // chat stops a run on any un-prevented window Esc
            setDraft(undefined)
          }
        }}
        onBlur={save}
      />
    </span>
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
  // Each part selects only what it shows, so a streaming reply re-renders the transcript's last message and the
  // token counters, not the header or the composer.
  const session = usePiStore(
    useShallow((st): ComposerSession | undefined => {
      const s = st.activeKey ? st.sessions[st.activeKey] : undefined
      return s && { key: s.key, switches: s.switches, status: s.status, queue: s.queue, holding: s.holding, model: s.model, actionError: s.actionError }
    })
  )
  const cwd = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.cwd : undefined))
  const empty = usePiStore((st) => !st.activeKey || !st.sessions[st.activeKey]?.messages.length)
  const sessionError = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.error : undefined))
  const globalError = usePiStore((s) => s.error)

  const error = sessionError ?? globalError
  // /rename with no name: put the caret in the header title.
  const [renameRequest, setRenameRequest] = useState(0)

  // What is typed belongs to one conversation: not to another session's, nor to the next one of a Pi that moved on.
  const conversation = session && placeOf(session)

  // One tree for both screens, with the composer keyed in the same place, so sending the first message docks it
  // without remounting (focus, attachments and a pending send survive).
  return (
    <div className={styles.conversation} data-empty={empty || undefined}>
      {session && (
        <header className={styles.top}>
          <Title key={conversation} sessionKey={session.key} editRequest={renameRequest} />
          <span className={styles.folder} data-testid="session-folder" title={cwd === undefined ? UNKNOWN_FOLDER : visiblePath(cwd)}>
            {cwd === undefined ? UNKNOWN_FOLDER : <VisiblePath path={cwd} />}
          </span>
        </header>
      )}
      {!empty && <GoneLines />}
      {empty ? (
        <div className={styles.empty}>
          <GoneLines />
          {error && (
            <pre role="alert" className={styles.error}>
              {error}
            </pre>
          )}
          <h1 className={styles.ask}>What should we work on?</h1>
        </div>
      ) : (
        session && <Transcript sessionKey={session.key} />
      )}
      {session && !empty && globalError && (
        <pre role="alert" className={styles.error}>
          {globalError}
        </pre>
      )}
      {/* Keyed: draft, attachments and refusals never carry over to another conversation. */}
      <Composer key={conversation} session={session} controls={controls} voice={voice} dialog={dialog} setPermissionLevel={setPermissionLevel} app={app} onRename={() => setRenameRequest((n) => n + 1)} />
      {empty && <div className={styles.below} />}
      <NoticeStack />
    </div>
  )
}
