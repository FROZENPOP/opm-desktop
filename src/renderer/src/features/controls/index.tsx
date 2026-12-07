import { usePiStore } from '../../store'

// Placeholder: the controls task replaces this folder.
export function Controls(): React.JSX.Element {
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const openSession = usePiStore((s) => s.openSession)

  const choose = async (): Promise<void> => {
    const folder = await window.pi.pickFolder()
    if (folder) await openSession({ cwd: folder })
  }

  return (
    <div>
      <button type="button" onClick={() => void choose()}>
        Choose folder
      </button>{' '}
      <span data-testid="folder">{cwd ?? 'No folder'}</span>
    </div>
  )
}
