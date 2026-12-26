// What to say when a session went away that was in front, or had an unsent message: a phone took it, or its Pi went on in
// another conversation.
import { create } from 'zustand'
import { samePath } from '../sidebar/sessions'
import type { Attachment } from './attachments'
import type { Draft } from './drafts'

export interface Gone {
  id: number
  file: string
  title: string
  /** 'closed': it was to be moved, and no Pi would start again for it. */
  what: 'archived' | 'deleted' | 'left' | 'closed'
  /** Archived or left with an unsent message, which is back when the session is opened again. */
  kept?: boolean
  /** Left: not the one on screen. */
  behind?: boolean
  /** Left: messages that are back with it, because Pi refused them, or because they were still in Pi's queue. */
  refused?: number
  waiting?: number
  /** Left: images of messages in Pi's queue. Pi doesn't give them back. */
  photos?: number
  /** The unsent message of a session that can't be opened again, and the names of what was attached to it. */
  lost?: { text: string; files: string[]; attachments: Attachment[] }
}
export const lostOf = ({ text, attachments }: Draft): Gone['lost'] => ({ text, files: attachments.map((a) => a.name), attachments })

interface GoneState {
  gone: Gone[]
  dismiss(id: number): void
}

let next = 1
export const useGone = create<GoneState>()((set) => ({
  gone: [],
  dismiss: (id) => set((s) => ({ gone: s.gone.filter((g) => g.id !== id) }))
}))

/** Takes away what was said of a session before, because it isn't so any more. Returns that. */
export function unsayGone(file: string): Gone | undefined {
  const { gone } = useGone.getState()
  const old = gone.find((g) => file && samePath(g.file) === samePath(file))
  if (old) useGone.setState({ gone: gone.filter((g) => g !== old) })
  return old
}

/** Of one session only the last thing that happened to it is said. */
export function sayGone(g: Omit<Gone, 'id'>): void {
  unsayGone(g.file)
  useGone.setState((s) => ({ gone: [...s.gone, { ...g, id: next++ }] }))
}

/** Pi went on in another conversation: what is said of the one it left grows as more of it becomes known. */
export function sayLeft(g: Omit<Gone, 'id' | 'what'>): void {
  const old = useGone.getState().gone.find((o) => o.what === 'left' && samePath(o.file) === samePath(g.file))
  if (!old) return sayGone({ ...g, what: 'left' })
  const lost = old.lost && g.lost ? lostOf({ text: [old.lost.text, g.lost.text].filter(Boolean).join('\n'), attachments: [...old.lost.attachments, ...g.lost.attachments] }) : (g.lost ?? old.lost)
  const next: Gone = { ...old, kept: old.kept || g.kept, refused: g.refused ?? old.refused, waiting: g.waiting ?? old.waiting, photos: g.photos ?? old.photos, lost }
  useGone.setState((s) => ({ gone: s.gone.map((o) => (o === old ? next : o)) }))
}

/** Another session is in front now: only a lost message still has to be seen. */
export const seenGone = (): void =>
  useGone.setState((s) => (s.gone.every((g) => g.lost) ? s : { gone: s.gone.filter((g) => g.lost) }))
