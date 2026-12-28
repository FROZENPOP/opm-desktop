import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { ArrowUp, Paperclip, Square, X } from 'lucide-react'
import { keyLabel } from '../../platform'
import { usePiStore, type SessionState } from '../../store'
import { AttachmentChips } from './attachment-chips'
import { CommandList } from './command-list'
import { loadCommands, optionId, permissionsArg, slashItems, slashQuery, type PiCommand } from './commands'
import { copyText, exportHtml, lastReply, saveHtmlDialog, showInFolder } from './api'
import { CHANGES_SESSION, isAppCommand, parseCommand, sessionTitle, THEMES, type AppActions, type ThemeName } from './builtins'
import { ForkPicker } from './fork-picker'
import { HelpDialog } from './help-dialog'
import { notify } from './notices'
import { QuitDialog } from './quit-dialog'
import { TreeDialog } from './tree-dialog'
import { inlineFiles, limitImages, MAX_IMAGES, readAttachments, toImages, type Attachment } from './attachments'
import { draftFor, drafts, type Draft } from './drafts'
import { give, giveBackAll, onReturn, placeOf, sendFrom, sending as onItsWay } from './returns'
import { Stats } from './stats'
import styles from './composer.module.css'

const appendLines = (draft: string, texts: string[]): string => [draft, ...texts].filter(Boolean).join('\n')

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** What the composer reads of its session: no messages or counters, so a streaming reply doesn't re-render it. */
export type ComposerSession = Pick<SessionState, 'key' | 'switches' | 'status' | 'queue' | 'holding' | 'model' | 'actionError'>

const isBusy = (s: Pick<SessionState, 'status'> | undefined): boolean =>
  s !== undefined && (s.status === 'running' || s.status === 'compacting' || s.status === 'retrying')

/**
 * Attachments come from the paperclip, paste and drag-drop; they stay until a send succeeds.
 * Idle: Enter sends, Shift+Enter is a newline. Running: Enter steers, Alt+Enter queues a follow-up,
 * Esc (anywhere) or the Stop button aborts. `/` at the start opens Pi's commands; `/permissions <level>` goes through
 * `setPermissionLevel` (the permission chip's setter) instead of being sent. The app's own commands (builtins.ts) are
 * handled here and never sent.
 */
export function Composer({
  session,
  controls,
  voice,
  dialog,
  setPermissionLevel,
  app,
  onRename
}: {
  session?: ComposerSession
  /** The shell's actions for /new, /model, /resume, /session, /settings, /instructions, /theme and /quit. */
  app?: AppActions
  /** /rename with no name: start editing the header title. */
  onRename?: () => void
  controls: ReactNode
  dialog?: ReactNode
  /** False for an invalid level; otherwise applies it and resolves to the error, if a session refused it. */
  setPermissionLevel?: (level: string) => false | Promise<string | undefined>
  voice?: (insert: (text: string) => void) => ReactNode
}): React.JSX.Element {
  const { prompt, steer, followUp, abort, removeQueued } = usePiStore.getState()
  const [saved] = useState(() => session && draftFor(session.key, usePiStore.getState().sessions[session.key]?.sessionFile))
  const [draft, setDraft] = useState(saved?.text ?? '')
  const [input, setInput] = useState<HTMLTextAreaElement | null>(null)
  const typed = useRef(draft) // the latest, for what runs after this box is gone
  useEffect(() => void (typed.current = draft), [draft])
  const [attachments, setAttachments] = useState<Attachment[]>(saved?.attachments ?? [])
  // The latest attachments for async adds; changed only through update(), in event handlers.
  const current = useRef<Attachment[]>(saved?.attachments ?? [])
  const update = useCallback((fn: (cur: Attachment[]) => Attachment[]): void => {
    current.current = fn(current.current)
    setAttachments(current.current)
  }, [])
  const [refused, setRefused] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const place = session && placeOf(session) // the same as long as this composer lives
  const [sending, setSending] = useState(() => place !== undefined && onItsWay(place) !== undefined)
  // The slash list: Pi's commands for this session, the highlighted row (for the query it was set on), the text
  // Escape closed it on, and the note shown when an extension command is typed during a run.
  const [commands, setCommands] = useState<{ key: string; list?: PiCommand[]; error?: string }>()
  const [highlight, setHighlight] = useState({ query: '', index: 0 })
  const [dismissed, setDismissed] = useState<string>()
  const [note, setNote] = useState<string>()
  // An app command's picker or dialog: /fork's list (in the slash list's place), /tree, /help, the quit confirm.
  const [panel, setPanel] = useState<'fork' | 'tree' | 'help' | 'quit'>()
  const listId = useId()

  /** Put text at the caret, with a space on either side where it would touch other text, and focus the box. */
  const insert = (text: string): void => {
    if (!input || !text) return
    const { value, selectionStart: start, selectionEnd: end } = input
    const before = value.slice(0, start)
    const after = value.slice(end)
    const head = before && !/\s$/.test(before) ? ' ' : ''
    const tail = after && !/^\s/.test(after) ? ' ' : ''
    const caret = start + head.length + text.length + tail.length
    flushSync(() => setDraft(before + head + text + tail + after))
    input.focus()
    input.setSelectionRange(caret, caret)
  }
  // Text that was here before (after a move, /reload or another session) is gone on with at its end.
  useEffect(() => input?.setSelectionRange(input.value.length, input.value.length), [input])
  // A new session, or Ctrl+N landing on the empty one, puts the caret here; never while a sidebar row is being
  // renamed (a double-click on a closed row opens it, then renames it).
  const focusRequest = usePiStore((s) => s.composerFocus)
  useEffect(() => {
    if (focusRequest && !document.activeElement?.closest('[data-rename]')) input?.focus()
  }, [focusRequest, input])

  // Keep the draft for this session, and tell the store: a session with a draft is never closed as empty.
  const draftKey = session?.key
  useEffect(() => {
    if (!draftKey || !place) return
    // What is on its way stays in the box until Pi has it, but it is no draft any more.
    const gone = onItsWay(place)?.attachments
    const rest = gone ? attachments.filter((a) => !gone.includes(a)) : attachments
    const kept = draft !== '' || rest.length > 0
    if (kept) drafts.set(draftKey, { text: draft, attachments: rest })
    else drafts.delete(draftKey)
    // While a send is on its way the box is already empty, but the session isn't: its first message is in flight.
    usePiStore.getState().setDraft(draftKey, kept || sending)
  }, [draftKey, place, draft, attachments, sending])
  // Pi's answer to a message, and text that comes back. When this composer is gone by then, it goes to its conversation.
  useEffect(() => {
    if (!place) return
    return onReturn(place, (d, how) => {
      if (how !== 'waiting') setSending(false)
      if (how === 'sent') {
        setRefused([])
        return update((cur) => cur.filter((a) => !d.attachments.includes(a)))
      }
      setDraft((t) => appendLines(t, [d.text]))
      update((cur) => [...cur, ...d.attachments.filter((a) => !cur.includes(a))])
    })
  }, [place, update])
  // A closed session's draft goes with it.
  useEffect(
    () => () => {
      if (draftKey && !usePiStore.getState().sessions[draftKey]) drafts.delete(draftKey)
    },
    [draftKey]
  )

  const busy = isBusy(session)
  const disabled = !session || session.status === 'exited'
  const key = session?.key

  const query = slashQuery(draft)
  const wanted = query !== undefined && draft !== dismissed
  const mine = commands?.key === key ? commands : undefined
  const items = query !== undefined ? slashItems(mine?.list, query) : []
  const listStatus = !key
    ? 'Commands load once Pi has started'
    : mine?.error
      ? `Couldn't load commands: ${mine.error}`
      : !mine
        ? 'Loading commands…'
        : undefined
  const listOpen = wanted && (listStatus !== undefined || items.length > 0)
  const active = highlight.query === query ? Math.min(highlight.index, Math.max(0, items.length - 1)) : 0
  // Asked each time the list opens; loadCommands answers from its cache after the first success.
  useEffect(() => {
    if (!wanted || !key) return
    let live = true
    loadCommands(key).then(
      (list) => live && setCommands({ key, list }),
      (e: unknown) => live && setCommands({ key, error: e instanceof Error ? e.message : String(e) })
    )
    return () => {
      live = false
    }
  }, [wanted, key])

  const pick = (c: PiCommand): void => {
    const text = `/${c.name} `
    flushSync(() => setDraft(text))
    setNote(undefined)
    input?.focus()
    input?.setSelectionRange(text.length, text.length)
  }
  const modelInput = session?.model?.input
  const imagesBlocked = modelInput !== undefined && !modelInput.includes('image')
  const images = attachments.filter((a) => a.kind === 'image').length
  // Several messages that came back can hold more than one may: all are shown, and which ones go is the owner's choice.
  const over = Math.max(0, images - MAX_IMAGES)
  const blocked = (imagesBlocked && images > 0) || over > 0

  const add = async (files: File[]): Promise<void> => {
    if (disabled || !files.length) return
    const read = await readAttachments(files)
    // Count images against the attachments as they are now, not when this read started.
    const { kept, errors } = limitImages(current.current, read.added)
    setRefused([...read.errors, ...errors])
    if (kept.length) update((cur) => [...cur, ...kept])
  }

  /** Put messages that never reached Pi (or came back out of its queue) back in the box, with what was attached. */
  const restore = useCallback(
    (work: Promise<Draft[]>): void => {
      const s = key === undefined ? undefined : usePiStore.getState().sessions[key]
      if (!s) return
      const was = { file: s.sessionFile, title: sessionTitle(s) }
      void work.then((messages) => giveBackAll(placeOf(s), messages, was))
    },
    [key]
  )

  const stoppable = busy || session?.holding === true
  useEffect(() => {
    if (!stoppable || !key) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) restore(abort(key))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stoppable, key, abort, restore])

  const closePanel = (): void => {
    setPanel(undefined)
    input?.focus()
  }

  /** /fork's pick and the tree's "Fork from here": Pi continues in a new file; the message goes in the box, behind what
   * is there by then: Pi can take its time. */
  const fork = async (entryId: string): Promise<void> => {
    closePanel()
    if (!key) return
    if (isBusy(usePiStore.getState().sessions[key])) return setNote('Wait for the run to finish to run /fork')
    const r = await usePiStore.getState().fork(key, entryId) // a failure shows in the session
    if (!r.ok) return
    if (r.data.cancelled) notify('Fork was cancelled')
    else {
      const s = usePiStore.getState().sessions[key]
      if (!s || placeOf(s) !== place || !r.data.text) return // gone, or Pi went on elsewhere since
      flushSync(() => give(s, { text: r.data.text!, attachments: [] }, 'waiting'))
      input?.focus()
      input?.setSelectionRange(input.value.length, input.value.length)
    }
  }

  /** One of the app's commands; never sent to Pi. Errors show in the note under the box. */
  const runApp = async (name: string, arg: string): Promise<void> => {
    if (!key || !session) return
    if (busy && CHANGES_SESSION.has(name)) return setNote(`Wait for the run to finish to run /${name}`)
    if (name === 'reload' && usePiStore.getState().opening) return setNote('Wait for the other session to open to run /reload')
    if (name === 'theme' && arg && !(THEMES as readonly string[]).includes(arg.toLowerCase()))
      return setNote(`There's no theme "${arg}". Use system, light or dark.`)
    setDraft('')
    typed.current = ''
    const st = usePiStore.getState()
    try {
      switch (name) {
        case 'rename':
        case 'name': {
          if (!arg) return onRename?.()
          const r = await st.renameSession(key, arg)
          if (!r.ok) setNote(`Couldn't rename: ${r.error}`)
          return
        }
        case 'compact':
          await st.compact(key, arg) // the result line and any error show in the conversation
          return
        case 'fork':
        case 'tree':
        case 'help':
        case 'hotkeys':
          return setPanel(name === 'hotkeys' ? 'help' : name)
        case 'clone': {
          const r = await st.clone(key)
          if (r.ok) notify(r.data.cancelled ? 'Clone was cancelled' : 'Cloned. The original is still in the sidebar.')
          return
        }
        case 'export': {
          const live = usePiStore.getState().sessions[key]
          const path = await saveHtmlDialog(live ? sessionTitle(live) : 'New session')
          if (!path) return
          await exportHtml(key, path)
          return notify('Exported', {
            label: 'Show in folder', // main shows only the path its save dialog returned
            run: () => void showInFolder(path).catch((e: unknown) => notify(reason(e)))
          })
        }
        case 'copy': {
          const text = await lastReply(key)
          if (text === null) return notify('No reply to copy yet')
          await copyText(text)
          return notify('Copied the last reply')
        }
        case 'new':
        case 'clear':
          return app?.newSession()
        case 'model':
          return app?.openModelMenu()
        case 'resume':
          return app?.focusSearch()
        case 'session':
          return app?.showSession()
        case 'settings':
          return app?.openSettings()
        case 'instructions':
          return app?.openSettings('instructions')
        case 'theme':
          if (!arg) return app?.openSettings()
          return await app?.setTheme(arg.toLowerCase() as ThemeName)
        case 'reload': {
          // The new session's composer starts with what is in this box by then (the old key's draft closes with it).
          const k = await st.reload(key, (next) => (typed.current || current.current.length > 0) && drafts.set(next, { text: typed.current, attachments: current.current }))
          if (k) notify('Pi restarted') // otherwise the store's error shows in the conversation
          return
        }
        case 'quit':
        case 'exit':
          if (Object.values(st.sessions).some(isBusy)) return setPanel('quit')
          return app?.quit()
      }
    } catch (e) {
      setNote(reason(e))
    }
  }

  const submit = async (asFollowUp: boolean): Promise<void> => {
    const text = draft.trim()
    if (!key || disabled || sending || blocked || (!text && !attachments.length)) return
    const command = parseCommand(text)
    if (command && isAppCommand(command.name)) return runApp(command.name, command.arg)
    // Through the chip's setter, so the chip and Pi never disagree; an invalid level goes to Pi, which answers it.
    const arg = permissionsArg(text)
    const applied = arg !== undefined && setPermissionLevel?.(arg)
    if (applied) {
      setDraft('')
      const error = await applied
      if (error) setNote(error)
      return
    }
    // Pi refuses extension commands as steer or follow-up; prompt templates and skills steer as usual. Ask Pi's
    // (cached) list whether or not the slash list ever opened: a pasted or restored `/undo ` never opens it.
    const name = busy ? /^\/(\S+)/.exec(text)?.[1] : undefined
    if (name) {
      setSending(true)
      const list = await loadCommands(key).catch(() => undefined) // unknown: send it, Pi answers
      setSending(false)
      if (list?.some((c) => c.name === name && c.source === 'extension')) {
        setNote(`Wait for the run to finish to run /${name}`)
        return
      }
    }
    const live = usePiStore.getState().sessions[key]
    if (!live || placeOf(live) !== place) return // Pi went on elsewhere while its list came: the text stayed behind
    const running = isBusy(live) // the run may have ended meanwhile
    const sent = attachments
    const message = inlineFiles(
      text,
      sent.flatMap((a) => (a.kind === 'text' ? [a] : []))
    )
    setDraft('')
    setSending(true)
    void sendFrom(live, { text, attachments: sent }, () => (running ? (asFollowUp ? followUp : steer)(key, message, toImages(sent), { text, attachments: sent }) : prompt(key, message, toImages(sent))))
  }

  const chips = session
    ? [
        ...session.queue.steering.map((text, index) => ({ kind: 'steering' as const, text, index })),
        ...session.queue.followUp.map((text, index) => ({ kind: 'followUp' as const, text, index }))
      ]
    : []

  return (
    <div className={styles.dock}>
      <div className={styles.column}>
        {chips.length > 0 && (
          <ul className={styles.chips} aria-label="Queued messages">
            {chips.map((c) => (
              <li key={`${c.kind}-${c.index}`} className={styles.chip} data-kind={c.kind}>
                <span className={styles.chipKind}>{c.kind === 'steering' ? 'Steer' : 'Follow-up'}</span>
                <span className={styles.chipText}>{c.text}</span>
                <button
                  type="button"
                  className={styles.icon}
                  aria-label={`Remove queued message: ${c.text}`}
                  onClick={() => key && restore(removeQueued(key, c.kind, c.index, c.text))}
                >
                  <X size={12} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {dialog}
        <div
          className={styles.box}
          data-dragging={dragging || undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault() // also keeps Electron from opening the dropped file
            e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
            setDragging(!disabled)
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false)
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(false)
            void add([...e.dataTransfer.files])
          }}
        >
          {dragging && (
            <div className={styles.dropTarget} aria-hidden>
              Drop files to attach
            </div>
          )}
          {attachments.length > 0 && (
            <AttachmentChips
              attachments={attachments}
              imagesBlocked={imagesBlocked}
              onRemove={(id) => update((cur) => cur.filter((a) => a.id !== id))}
            />
          )}
          {(refused.length > 0 || blocked || session?.actionError) && (
            <div role="alert" className={styles.notice}>
              {session?.actionError && <p>{session.actionError}</p>}
              {over > 0 && (
                <p>{`${images} images are attached, and one message can have ${MAX_IMAGES}. Remove ${over} to send.`}</p>
              )}
              {imagesBlocked && images > 0 && (
                <p>{`${session?.model?.id ?? 'This model'} can't read images. Remove them to send.`}</p>
              )}
              {refused.map((r) => (
                <p key={r}>{r}</p>
              ))}
            </div>
          )}
          <textarea
            ref={setInput}
            aria-label="Message"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={listOpen}
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen && items.length ? optionId(listId, active) : undefined}
            className={styles.input}
            rows={1}
            value={draft}
            disabled={disabled}
            placeholder={
              !session
                ? 'Choose a folder to start'
                : busy
                  ? keyLabel('Enter to steer, Alt+Enter to queue a follow-up')
                  : 'Message Pi'
            }
            onChange={(e) => {
              setDraft(e.target.value)
              setNote(undefined)
              setDismissed(undefined) // Escape closes the list until the next edit
            }}
            onPaste={(e) => {
              // Files without plain text (a screenshot, files copied in Explorer) attach; anything with text pastes it.
              const files = [...e.clipboardData.files]
              if (!files.length || e.clipboardData.types.includes('text/plain')) return
              e.preventDefault()
              void add(files)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return // an IME is choosing characters; these keys are its own
              if (listOpen && e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation() // closes the list; doesn't also stop a run
                setDismissed(draft)
                return
              }
              if (listOpen && items.length) {
                const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
                if (step) {
                  e.preventDefault()
                  setHighlight({ query: query ?? '', index: (active + step + items.length) % items.length })
                  return
                }
                // Alt+Enter keeps its meaning (queue a follow-up); it falls through to submit below. So does Enter on an
                // app command typed in full (`/help`): it runs, as there is nothing left to complete.
                const typed = items[active].source === 'app' && query === items[active].name
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.altKey && !typed)) {
                  e.preventDefault()
                  pick(items[active])
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                setDismissed(draft) // the list closes either way
                void submit(e.altKey)
              }
            }}
          />
          {panel === 'fork' && key && (
            <ForkPicker sessionKey={key} onPick={(m) => void fork(m.entryId)} onClose={closePanel} />
          )}
          {listOpen && (
            <CommandList
              id={listId}
              commands={items}
              status={listStatus}
              active={active}
              onHover={(index) => setHighlight({ query: query ?? '', index })}
              onPick={pick}
            />
          )}
          {/* One row that never wraps. Left: Attach, then the permission chip (from `controls`). Right, by CSS order:
              the model chip (controls), stats, mic, Send. */}
          <div className={styles.bar}>
            <label className={styles.tool} aria-disabled={disabled || undefined} title="Attach images or text files">
              <Paperclip size={16} aria-hidden />
              <input
                type="file"
                multiple
                className={styles.fileInput}
                aria-label="Attach files"
                disabled={disabled}
                onChange={(e) => {
                  void add([...(e.target.files ?? [])])
                  e.target.value = '' // the same file can be picked again
                }}
              />
            </label>
            <div className={styles.controls}>{controls}</div>
            {session && <Stats sessionKey={session.key} />}
            <div className={styles.voice}>{voice?.(insert)}</div>
            {stoppable ? (
              <button type="button" className={styles.send} aria-label="Stop" onClick={() => key && restore(abort(key))}>
                <Square size={14} aria-hidden fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className={styles.send}
                aria-label="Send"
                disabled={disabled || sending || blocked || (!draft.trim() && !attachments.length)}
                onClick={() => void submit(false)}
              >
                <ArrowUp size={16} aria-hidden />
              </button>
            )}
          </div>
        </div>
        {note && (
          <p role="status" className={styles.slashNote}>
            {note}
          </p>
        )}
        {panel === 'tree' && key && <TreeDialog sessionKey={key} onFork={(id) => void fork(id)} onClose={closePanel} />}
        {panel === 'help' && <HelpDialog onClose={closePanel} />}
        {panel === 'quit' && (
          <QuitDialog
            running={Object.values(usePiStore.getState().sessions).filter(isBusy).length}
            onQuit={() => app?.quit()}
            onClose={closePanel}
          />
        )}
      </div>
    </div>
  )
}
