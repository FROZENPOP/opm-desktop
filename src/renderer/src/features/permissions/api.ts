// The window.pi calls this feature makes. respondExtensionUi lands with skeleton's v2 IPC; until then it is typed
// here from Pi's own RPC types. ponytail: swap these local types for shared/ipc's once skeleton-v2 merges.
import type { RpcExtensionUIRequest } from '@earendil-works/pi-coding-agent'
import type { PermissionLevel, PiEvent, RpcResult, SessionKey } from '../../../../shared/ipc'
import { levelCommand } from '../../store/permission-level'

export type ExtensionUiRequest = RpcExtensionUIRequest
export type ExtensionUiResponse =
  | { id: string; value: string }
  | { id: string; confirmed: boolean }
  | { id: string; cancelled: true }

type V2 = { respondExtensionUi(key: SessionKey, response: ExtensionUiResponse): Promise<void> }

export const respondExtensionUi = (key: SessionKey, response: ExtensionUiResponse): Promise<void> =>
  (window.pi as unknown as V2).respondExtensionUi(key, response)

export const sendLevel = (key: SessionKey, level: PermissionLevel): Promise<RpcResult<unknown>> =>
  window.pi.send(key, levelCommand(level))

export function onExtensionUiRequest(cb: (key: SessionKey, request: ExtensionUiRequest) => void): () => void {
  return window.pi.onEvent((key: SessionKey, event: PiEvent) => {
    if (event.type === 'extension_ui_request') cb(key, event as ExtensionUiRequest)
  })
}
