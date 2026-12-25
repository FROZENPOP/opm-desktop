import { usePiStore } from '../../store'
import { usePending } from './pending'
import { DialogCard } from './dialog-card'

/** The active session's oldest open extension dialog, as a card above the composer (chat renders it there). */
export function ExtensionUiCard(): React.JSX.Element | null {
  const key = usePiStore((s) => s.activeKey)
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const dialog = usePending((s) => (key ? s.dialogs[key]?.[0] : undefined))
  if (!key || !dialog) return null
  return <DialogCard key={`${key} ${dialog.id}`} sessionKey={key} dialog={dialog} cwd={cwd} />
}
