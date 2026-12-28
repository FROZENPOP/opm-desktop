// Text that comes back: a message Pi refused, or one it let go of while it waited in Pi's queue. It goes to the
// conversation it was written in, whichever is on screen by then, and is never sent by itself.
import { usePiStore, type SessionState } from '../../store'
import { samePath } from '../sidebar/sessions'
import { sessionTitle } from './builtins'
import { addDraft, drafts, joined, keepFor, type Draft } from './drafts'
import { lostOf, sayLeft } from './gone'

/** The conversation a composer is for: a session's, until its Pi goes on in another one by itself. */
export const placeOf = (s: Pick<SessionState, 'key' | 'switches'>): string => `${s.key} ${s.switches ?? 0}`

/** 'sent': Pi took it. 'refused': it didn't. 'waiting': it was in Pi's queue. */
export type Came = 'sent' | 'refused' | 'waiting'

// All by placeOf.
const boxes = new Map<string, (d: Draft, how: Came) => void>()
const onItsWay = new Map<string, { draft: Draft; file?: string; title: string }>()
const left = new Map<string, { file: string; title: string; saved: boolean }>()

/** A composer hears what comes back to its conversation. Returns how to stop. */
export function onReturn(place: string, box: (d: Draft, how: Came) => void): () => void {
  boxes.set(place, box)
  return () => void (boxes.get(place) === box && boxes.delete(place))
}

/** The message of this conversation that Pi hasn't answered yet. It isn't in the draft: that is what stays if Pi takes it. */
export const sending = (place: string): Draft | undefined => onItsWay.get(place)?.draft

/** Sends a message: `send` resolves whether Pi took it. */
export async function sendFrom(s: SessionState, draft: Draft, send: () => Promise<boolean>): Promise<void> {
  const place = placeOf(s)
  onItsWay.set(place, { draft, file: s.sessionFile, title: sessionTitle(s) })
  drafts.delete(s.key) // the composer puts back what isn't sent along
  const ok = await send()
  const { file, title } = onItsWay.get(place)!
  if (!ok) giveBack(place, draft, 'refused', 1, { file, title })
  onItsWay.delete(place)
  if (!ok) return
  boxes.get(place)?.(draft, 'sent')
  if (!boxes.has(place) && now(place)) usePiStore.getState().setDraft(s.key, drafts.has(s.key))
}

const now = (place: string): SessionState | undefined => Object.values(usePiStore.getState().sessions).find((s) => placeOf(s) === place)

/** Pi goes on in another conversation. `saved`: the one it leaves can be opened again. */
export function leave(s: SessionState, title: string, saved: boolean): void {
  left.set(placeOf(s), { file: s.sessionFile!, title, saved })
}

/** `n`: how many messages `d` holds. `was`: where to find a session that has been closed since. */
export function giveBack(place: string, d: Draft, how: 'refused' | 'waiting', n = 1, was?: { file?: string; title?: string }): void {
  if (!d.text && !d.attachments.length) return
  const from = left.get(place)
  // Not the box alone: it may be on its way out, and what it is given then is lost.
  if (!from && now(place)) return give(now(place)!, d, how)
  const file = from?.file ?? was?.file
  const title = from?.title ?? was?.title ?? ''
  if (from?.saved === false) return sayLeft({ file: from.file, title, lost: lostOf(d) })
  if (file === undefined) return
  const again = Object.values(usePiStore.getState().sessions).find((s) => s.sessionFile && samePath(s.sessionFile) === samePath(file))
  if (again) give(again, d, how)
  else keepFor(file, d, title)
  if (from) sayLeft({ file, title, [how]: n })
}

/** Puts it in the box of an open session. */
export function give(s: SessionState, d: Draft, how: Came): void {
  addDraft(s.key, d)
  usePiStore.getState().setDraft(s.key, true)
  boxes.get(placeOf(s))?.(d, how)
}

/** Gives back messages that waited in Pi's queue. */
export function giveBackAll(place: string, messages: Draft[], was?: { file?: string; title?: string }): void {
  const its = messages.filter((d) => d.text || d.attachments.length) // of a phone's photo there is nothing here
  giveBack(place, joined(its), 'waiting', its.length, was)
}
