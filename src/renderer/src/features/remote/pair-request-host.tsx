import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RemotePairRequest } from '../../../../shared/ipc'
import { FocusReturn } from './focus-return'
import { PairRequestDialog } from './pair-request-dialog'

/**
 * Mounted once at the shell root: "Allow <phone> to control OPM Desktop?" over whatever is on screen, Settings
 * included, one request at a time, oldest first. Main says when a request is over (answered, timed out, or the phone
 * went away); its dialog then goes.
 */
export function PairRequestHost(): React.JSX.Element | null {
  const [requests, setRequests] = useState<RemotePairRequest[]>([])
  useEffect(() => {
    const drop = (id: string): void => setRequests((all) => all.filter((r) => r.id !== id))
    const offs = [
      window.pi.onRemotePairRequest?.((r) => setRequests((all) => [...all.filter((x) => x.id !== r.id), r])),
      window.pi.onRemotePairEnded?.(drop)
    ]
    return () => offs.forEach((off) => off?.())
  }, [])
  const [first, ...rest] = requests
  if (!first) return null
  // Keyed: the next request starts with a dialog of its own, so a double click on this one can't answer it.
  return createPortal(
    <FocusReturn>
      <PairRequestDialog key={first.id} request={first} waiting={rest.length} />
    </FocusReturn>,
    document.body
  )
}
