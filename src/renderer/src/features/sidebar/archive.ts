// Putting sessions away and bringing them back, and what a phone does to sessions while the window is open.
import { create } from 'zustand'
import type { SessionChange, SessionKey, SessionSummary } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import { sessionTitle } from '../chat/builtins'
import { keepDraft, takeDraft } from '../chat/drafts'
import { sayGone, seenGone } from '../chat/gone'
import { rowTitle, samePath } from './sessions'

/** How long the line with Undo stays. */
export const UNDO_MS = 6000

interface ArchiveState {
  /** The session archived last, while it can be brought back with Undo. */
  undo?: SessionSummary
  /** The Archived group, closed at first. */
  open: boolean
}
// Outside the sidebar, which goes when it is hidden: the line lives its 6 s, and the group stays as it was.
export const useArchive = create<ArchiveState>()(() => ({ open: false }))

let timer: ReturnType<typeof setTimeout> | undefined
const setUndo = (undo: SessionSummary | undefined): void => {
  clearTimeout(timer)
  useArchive.setState({ undo })
  if (undo) timer = setTimeout(() => useArchive.setState({ undo: undefined }), UNDO_MS)
}
export const forgetUndo = (): void => setUndo(undefined)

// Files the window itself is archiving or deleting right now: their change is no news.
const own = new Set<string>()
let archivings = 0
/** Whether a session that leaves the front does so because the owner archives it here. */
export const isArchiving = (): boolean => archivings > 0
/** Runs `work`, which archives or deletes this file. */
export async function asOwn<T>(file: string, work: () => Promise<T>): Promise<T> {
  own.add(samePath(file))
  try {
    return await work()
  } finally {
    own.delete(samePath(file))
  }
}

/** The store's session a change is about; one whose Pi has ended is known by its file only. */
const held = ({ key, file }: { key?: SessionKey; file: string }): SessionKey | undefined => {
  const { sessions } = usePiStore.getState()
  if (key !== undefined && sessions[key]) return key
  return Object.values(sessions).find((s) => file && s.sessionFile && samePath(s.sessionFile) === samePath(file))?.key
}

/**
 * Archives the session, or throws with the reason and leaves everything as it was: main refuses a working session,
 * saves the mark and closes the Pi in one step, so the window closes nothing before that.
 */
export async function archiveSession(s: SessionSummary): Promise<void> {
  if (own.has(samePath(s.file))) return
  archivings++
  try {
    await asOwn(s.file, async () => {
      await window.pi.archiveSession!(s.file, true)
      archived(held(s), s.file)
    })
  } finally {
    archivings--
  }
  setUndo(s)
}

export async function unarchiveSession(file: string): Promise<void> {
  forgetUndo()
  await window.pi.archiveSession!(file, false)
}

/** Takes an archived session out of the window, its draft kept for when it is opened again. True when it had one. */
function archived(key: SessionKey | undefined, file: string): boolean {
  const s = key === undefined ? undefined : usePiStore.getState().sessions[key]
  if (!s) return false
  const kept = keepDraft(s.key, file, sessionTitle(s))
  usePiStore.getState().dropSession(s.key)
  return kept
}

function onChange(c: SessionChange): void {
  const { undo } = useArchive.getState()
  // Not for 'archived': main tells of the window's own one too when the session was open, sometimes after it has answered.
  if (undo && (c.what === 'unarchived' || c.what === 'deleted') && samePath(undo.file) === samePath(c.file)) forgetUndo()
  const st = usePiStore.getState()
  const key = held(c)
  if (c.what === 'renamed' && key !== undefined && c.name !== undefined) st.adoptName(key, c.name)
  if (c.what === 'renamed' || c.what === 'unarchived') return // the sidebar reads the list again

  const s = key === undefined ? undefined : st.sessions[key]
  const front = s !== undefined && s.key === st.activeKey
  const mine = own.has(samePath(c.file))
  if (c.what === 'archived') {
    const kept = archived(key, c.file)
    if (front && !mine) sayGone({ title: sessionTitle(s), what: 'archived', kept })
    return
  }
  const { draft, title } = takeDraft(key, c.file)
  if (s) st.dropSession(s.key)
  if (mine || (!front && !draft)) return
  sayGone({
    title: s ? sessionTitle(s) : (title ?? rowTitle({})),
    what: 'deleted',
    lost: draft && { text: draft.text, files: draft.attachments.map((a) => a.name) }
  })
}

/** Follows what a phone does to sessions. Call once; returns how to stop. */
export function connectChanges(): () => void {
  const offChange = window.pi.onSessionChanged?.(onChange)
  const offStore = usePiStore.subscribe((st, prev) => {
    if (st.activeKey && st.activeKey !== prev.activeKey) seenGone()
  })
  return () => {
    offChange?.()
    offStore()
  }
}
