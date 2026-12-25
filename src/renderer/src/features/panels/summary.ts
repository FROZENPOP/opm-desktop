// The Context, Environment and Activity sections' one-line summaries. The panels stay mounted while collapsed and
// record what they fetch here, so a summary never costs a second request.
import { create } from 'zustand'
import type { SessionKey } from '../../../../shared/ipc'
import { UNKNOWN_FOLDER, usePiStore } from '../../store'
import { visibleText } from '../../visible-text'
import { isBusy } from './started'

/** The git branch of the folder a session was in when that was asked. */
interface Branch {
  cwd?: string
  name?: string
}
interface Fetched {
  percent: Record<SessionKey, number | undefined>
  branch: Record<SessionKey, Branch | undefined>
}
const useFetched = create<Fetched>(() => ({ percent: {}, branch: {} }))

export const recordPercent = (key: SessionKey, percent: number | undefined): void =>
  useFetched.setState((f) => ({ percent: { ...f.percent, [key]: percent } }))
export const recordBranch = (key: SessionKey, branch: Branch | undefined): void =>
  useFetched.setState((f) => ({ branch: { ...f.branch, [key]: branch } }))

/** The active session's context use, 0-100, once the Context panel has fetched it. */
export function useContextPercent(): number | undefined {
  const key = usePiStore((st) => st.activeKey)
  return useFetched((f) => (key ? f.percent[key] : undefined))
}

/** "opm-desktop · main": the folder name and, when known, the git branch. */
export function useEnvironmentSummary(): string {
  const key = usePiStore((st) => st.activeKey)
  const cwd = usePiStore((st) => (st.activeKey ? st.sessions[st.activeKey]?.cwd : undefined))
  const branch = useFetched((f) => (key ? f.branch[key] : undefined))
  if (!key) return ''
  const folder = cwd ? visibleText(cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd) : UNKNOWN_FOLDER
  return [folder, branch?.cwd === cwd ? branch?.name : undefined].filter(Boolean).join(' · ')
}

/** "2 running" or "Idle", across every open session. */
export function useActivitySummary(): string {
  const n = usePiStore((st) => Object.values(st.sessions).filter((s) => isBusy(s.status)).length)
  return n ? `${n} running` : 'Idle'
}
