// What to say when a session went away that was in front, or had an unsent message: a phone took it, or its Pi went on in
// another conversation.
import { create } from 'zustand'
import { samePath } from '../sidebar/sessions'

export interface Gone {
  id: number
  file: string
  title: string
  what: 'archived' | 'deleted' | 'left'
  /** Archived or left with an unsent message, which is back when the session is opened again. */
  kept?: boolean
  /** The unsent message of a session that can't be opened again, and the names of what was attached to it. */
  lost?: { text: string; files: string[] }
}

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

/** Another session is in front now: only a lost message still has to be seen. */
export const seenGone = (): void =>
  useGone.setState((s) => (s.gone.every((g) => g.lost) ? s : { gone: s.gone.filter((g) => g.lost) }))
