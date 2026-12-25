import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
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
  const answered = useRef(new Set<string>())
  const answeredHere = useRef(false)
  useEffect(() => {
    const drop = (id: string): void => {
      answeredHere.current = answered.current.delete(id)
      // At once, FocusReturn's part included: no key or click may come between the dialog going and its guard.
      flushSync(() => setRequests((all) => all.filter((r) => r.id !== id)))
    }
    const offs = [
      window.pi.onRemotePairRequest?.((r) => setRequests((all) => [...all.filter((x) => x.id !== r.id), r])),
      window.pi.onRemotePairEnded?.(drop)
    ]
    return () => offs.forEach((off) => off?.())
  }, [])
  const answer = async (id: string, allow: boolean): Promise<void> => {
    answered.current.add(id)
    try {
      await window.pi.answerRemotePair?.(id, allow)
    } catch (e) {
      answered.current.delete(id)
      throw e
    }
  }
  const [first, ...rest] = requests
  if (!first) return null
  // Keyed: the next request starts with a dialog of its own, so a double click on this one can't answer it.
  return createPortal(
    <FocusReturn answeredHere={answeredHere}>
      <PairRequestDialog key={first.id} request={first} waiting={rest.length} onAnswer={(allow) => answer(first.id, allow)} />
    </FocusReturn>,
    document.body
  )
}
