// Short notices from the app's commands ("Copied the last reply", "Exported" with Show in folder). They live outside
// the composer, so one survives the composer remounting (a /reload gives the session a new key).
import { create } from 'zustand'

export interface Notice {
  id: number
  message: string
  action?: { label: string; run: () => void }
}

interface Notices {
  notices: Notice[]
  dismiss(id: number): void
}

let next = 1
export const useNotices = create<Notices>()((set) => ({
  notices: [],
  dismiss: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }))
}))

export function notify(message: string, action?: Notice['action']): void {
  const notice = { id: next++, message, ...(action ? { action } : {}) }
  useNotices.setState((s) => ({ notices: [...s.notices, notice] }))
}
