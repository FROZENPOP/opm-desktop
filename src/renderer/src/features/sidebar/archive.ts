// Putting sessions away and bringing them back, and what a phone does to sessions while the window is open.
import { create } from 'zustand'
import type { SessionChange, SessionKey, SessionSummary } from '../../../../shared/ipc'
import { onDropped, onMove, onSwitch, usePiStore, type Landed, type SessionState } from '../../store'
import { sessionTitle } from '../chat/builtins'
import { drafts, keepDraft, keepFor, takeDraft } from '../chat/drafts'
import { lostOf, sayGone, sayLeft, seenGone, unsayGone } from '../chat/gone'
import { give, giveBack, leave, placeOf } from '../chat/returns'
import { rowTitle, samePath } from './sessions'

/** How long the line with Undo stays. */
export const UNDO_MS = 6000

interface ArchiveState {
  /** The session archived last, while it can be brought back with Undo. */
  undo?: SessionSummary
  /** The Archived group, closed at first. */
  open: boolean
  /** What is being done to a session right now, by samePath(file). It can take seconds: main asks Pi which file it is on. */
  doing: Record<string, { what: Doing; title: string }>
}
export type Doing = 'Renaming' | 'Moving' | 'Deleting' | 'Archiving' | 'Bringing back'
// Outside the sidebar, which goes when it is hidden: the line lives its 6 s, the group stays as it was, and a session
// something is being done to still says so.
export const useArchive = create<ArchiveState>()(() => ({ open: false, doing: {} }))

let timer: ReturnType<typeof setTimeout> | undefined
const setUndo = (undo: SessionSummary | undefined): void => {
  clearTimeout(timer)
  useArchive.setState({ undo })
  if (undo) timer = setTimeout(() => useArchive.setState({ undo: undefined }), UNDO_MS)
}
export const forgetUndo = (): void => setUndo(undefined)
const isUndo = (file: string): boolean => {
  const { undo } = useArchive.getState()
  return undo !== undefined && samePath(undo.file) === samePath(file)
}

/** Runs `work` on a session unless something is being done to it already: then nothing happens, and it resolves false. */
export async function whileDoing(s: SessionSummary, what: Doing, work: () => Promise<unknown>): Promise<boolean> {
  const file = samePath(s.file)
  if (useArchive.getState().doing[file]) return false
  useArchive.setState((st) => ({ doing: { ...st.doing, [file]: { what, title: rowTitle(s) } } }))
  try {
    await work()
    return true
  } finally {
    useArchive.setState((st) => ({ doing: Object.fromEntries(Object.entries(st.doing).filter(([f]) => f !== file)) }))
  }
}

// What the window itself is doing to a file right now: the news of that is no news. Anything else a phone did.
const own = new Map<string, SessionChange['what']>()
let archivings = 0
// Files brought back while the window archives them: a message in one, or a phone, took the mark off again.
const broughtBack = new Set<string>()
/** Whether a session that leaves the front does so because the owner archives it here. */
export const isArchiving = (): boolean => archivings > 0
/** Runs `work`, which archives or deletes this file. */
export async function asOwn<T>(file: string, what: 'archived' | 'deleted', work: () => Promise<T>): Promise<T> {
  own.set(samePath(file), what)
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

/** The session that main has just archived or deleted, when the window still has it: its Pi has ended. Or main found that
 * Pi in another conversation and let it be: then that one is shown instead, and nothing is left to take away. */
async function stillOn(file: string): Promise<SessionKey | undefined> {
  const st = usePiStore.getState()
  const key = held({ file })
  if (key !== undefined && st.sessions[key].status !== 'exited') await st.refreshState(key)
  return held({ file }) === key ? key : undefined
}

/**
 * Archives the session, or throws with the reason and leaves everything as it was: main refuses a working session,
 * saves the mark and closes the Pi in one step, so the window closes nothing before that.
 */
export async function archiveSession(s: SessionSummary): Promise<void> {
  const file = samePath(s.file)
  archivings++
  broughtBack.delete(file)
  try {
    await asOwn(s.file, 'archived', async () => {
      await window.pi.archiveSession!(s.file, true)
      archived(await stillOn(s.file), s.file)
    })
    // Its Pi is closed, but the session isn't archived.
    if (broughtBack.has(file)) throw new Error('It was brought back at once, by a message in it or from your phone.')
  } finally {
    archivings--
    broughtBack.delete(file)
  }
  setUndo(s)
}

/**
 * The owner deletes the session here, or it throws with the reason and leaves everything as it was: like Archive, main
 * refuses a working session and closes the Pi of an open one. Then there is nothing left to undo, or to say of it.
 */
export async function deleteSession(file: string): Promise<void> {
  await window.pi.deleteSession(file)
  const key = await stillOn(file)
  if (key !== undefined) {
    takeDraft(key, file)
    usePiStore.getState().dropSession(key)
  }
  takeDraft(undefined, file) // one it was archived with
  if (isUndo(file)) forgetUndo()
  unsayGone(file)
}

export async function unarchiveSession(file: string): Promise<void> {
  if (isUndo(file)) clearTimeout(timer) // the line stays until it is done
  try {
    await window.pi.archiveSession!(file, false)
    unsayGone(file)
  } finally {
    if (isUndo(file)) forgetUndo()
  }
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
  // Not for 'archived': main tells of the window's own one too when the session was open, sometimes after it has answered.
  if ((c.what === 'unarchived' || c.what === 'deleted') && isUndo(c.file)) forgetUndo()
  const st = usePiStore.getState()
  const key = held(c)
  // Not by the file: only this very session's Pi is there, and it may not be in the store yet. Together with what follows
  // from the other file it shows at once, before any question asked from there.
  if (c.key !== undefined && c.cwd !== undefined) st.setFolder(c.key, c.cwd)
  if (c.what === 'renamed' && key !== undefined) {
    // With a key its Pi took the name, and has said so in its place among newer names. The file is another one when Pi went
    // on in another conversation just as it was renamed.
    if (c.key === undefined) c.name !== undefined && st.adoptName(key, c.name)
    else if (c.file) st.wentOn(key, c.file)
  }
  if (c.what === 'unarchived') {
    unsayGone(c.file)
    if (own.get(samePath(c.file)) === 'archived') broughtBack.add(samePath(c.file))
  }
  if (c.what === 'renamed' || c.what === 'unarchived') return // the sidebar reads the list again

  const s = key === undefined ? undefined : st.sessions[key]
  const front = s !== undefined && s.key === st.activeKey
  const mine = own.get(samePath(c.file)) === c.what
  if (c.what === 'archived') {
    const kept = archived(key, c.file)
    if (front && !mine) sayGone({ file: c.file, title: sessionTitle(s), what: 'archived', kept })
    return
  }
  const { draft, title } = takeDraft(key, c.file)
  if (s) st.dropSession(s.key)
  const said = unsayGone(c.file) // that it was archived, while it was in front
  if (mine || (!front && !draft && !said)) return
  sayGone({
    file: c.file,
    title: s ? sessionTitle(s) : (title ?? said?.title ?? rowTitle({})),
    what: 'deleted',
    lost: draft && lostOf(draft)
  })
}

/** Pi goes to another conversation: an unsent message stays with the one it was written for, or is given back. */
function onSwitched(s: SessionState, saved: boolean): void {
  const front = s.key === usePiStore.getState().activeKey
  const from = s.sessionFile!
  const title = sessionTitle({ ...s, name: undefined }) // the name may be the other one's already
  const kept = saved && keepDraft(s.key, from, title)
  const { draft } = saved ? {} : takeDraft(s.key, from)
  leave(s, title, saved) // a message on its way may still be refused
  if (front || draft) sayLeft({ file: from, title, behind: !front, kept, lost: draft && lostOf(draft) })
}

/** The session is closed and opened again in another folder: what wasn't sent goes along. */
function onMoving(s: SessionState): ((to: Landed) => void) | undefined {
  const draft = drafts.get(s.key)
  if (!draft) return undefined
  const title = sessionTitle(s)
  drafts.delete(s.key)
  return (to) => {
    if (!to) return sayGone({ file: s.sessionFile ?? '', title, what: 'closed', lost: lostOf(draft) })
    if ('file' in to) return keepFor(to.file, draft, title)
    const there = usePiStore.getState().sessions[to.key]
    if (there) return give(there, draft, 'waiting')
    drafts.set(to.key, draft)
    usePiStore.getState().setDraft(to.key, true) // before its composer is there: it isn't empty
  }
}

/** Follows what a phone, or Pi by itself, does to sessions. Call once; returns how to stop. */
export function connectChanges(): () => void {
  const offChange = window.pi.onSessionChanged?.(onChange)
  const offStore = usePiStore.subscribe((st, prev) => {
    if (st.activeKey && st.activeKey !== prev.activeKey) seenGone()
  })
  const offSwitch = onSwitch(onSwitched)
  const offMove = onMove(onMoving)
  const offDropped = onDropped((s, texts, photos) => {
    const back = texts.filter(Boolean) // one that was only a photo has nothing to give back
    giveBack(placeOf(s), { text: back.join('\n'), attachments: [] }, 'waiting', back.length, { photos })
  })
  return () => {
    offSwitch()
    offMove()
    offDropped()
    offChange?.()
    offStore()
  }
}
