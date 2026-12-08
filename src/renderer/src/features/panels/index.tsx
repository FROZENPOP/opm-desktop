// Stub from the architect: features/panels replaces it. Contract in ARCHITECTURE.md ("How the shell composes v2 features").
import type { SessionKey } from '../../../../shared/ipc'

export function ContextPanel(): React.JSX.Element | null {
  return null
}

export function EnvironmentPanel(): React.JSX.Element | null {
  return null
}

export function ActivityPanel(_props: { pendingApprovals: Record<SessionKey, number> }): React.JSX.Element | null {
  return null
}
