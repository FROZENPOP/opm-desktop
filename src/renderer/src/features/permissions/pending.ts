// Stub from the architect: features/permissions replaces it. Contract in ARCHITECTURE.md ("How the shell composes v2 features").
import type { SessionKey } from '../../../../shared/ipc'

/** Approvals waiting per session, for the Activity tab. */
export function usePendingApprovals(): Record<SessionKey, number> {
  return {}
}
