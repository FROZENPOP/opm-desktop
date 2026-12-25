import { useEffect, useState } from 'react'
import type { RemoteInfo } from '../../../../shared/ipc'
import { errorMessage } from '../../store'

/** Remote control's state as main reports it: undefined while loading. `setInfo` takes setRemote's answer. */
export function useRemote(): { info?: RemoteInfo; error?: string; setInfo: (info: RemoteInfo) => void } {
  const [info, setInfo] = useState<RemoteInfo>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!window.pi.getRemote) return
    let live = true
    const off = window.pi.onRemote?.(setInfo)
    window.pi.getRemote().then(
      (i) => live && setInfo((pushed) => pushed ?? i), // a change pushed while this was loading is newer
      (e: unknown) => live && setError(`Couldn't read remote control's state: ${errorMessage(e)}`)
    )
    return () => {
      live = false
      off?.()
    }
  }, [])
  return { info, error, setInfo }
}
