// What to say when a phone took a session away: the one that was in front, or one with an unsent message.
import { create } from 'zustand'

export interface Gone {
  id: number
  title: string
  what: 'archived' | 'deleted'
  /** Archived with an unsent message, which is back when the session is opened again. */
  kept?: boolean
  /** The unsent message of a deleted session, and the names of what was attached to it. */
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

export const sayGone = (g: Omit<Gone, 'id'>): void => useGone.setState((s) => ({ gone: [...s.gone, { ...g, id: next++ }] }))

/** Another session is in front now: only a lost message still has to be seen. */
export const seenGone = (): void =>
  useGone.setState((s) => (s.gone.every((g) => g.lost) ? s : { gone: s.gone.filter((g) => g.lost) }))
