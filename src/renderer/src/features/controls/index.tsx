import { errorMessage, usePiStore } from '../../store'

// Placeholder: the controls task replaces this folder.
export function Controls(): React.JSX.Element {
  const cwd = usePiStore((s) => (s.activeKey ? s.sessions[s.activeKey]?.cwd : undefined))
  const openSession = usePiStore((s) => s.openSession)
  const opening = usePiStore((s) => s.opening)

  const choose = async (): Promise<void> => {
    let folder: string | null
    try {
      folder = await window.pi.pickFolder()
    } catch (e) {
      usePiStore.setState({ error: errorMessage(e) })
      return
    }
    if (folder) await openSession({ cwd: folder })
  }

  return (
    <div>
      <button type="button" disabled={opening !== undefined} onClick={() => void choose()}>
        Choose folder
      </button>{' '}
      <span data-testid="folder">{cwd ?? 'No folder'}</span>
      {opening && <span role="status"> Starting Pi… ({opening.cwd})</span>}
    </div>
  )
}
