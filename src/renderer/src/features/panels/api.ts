// The window.pi calls the panels make: getEnvironment, and `send` for five Pi commands only.
import type { EnvironmentInfo, RpcResult, SessionKey } from '../../../../shared/ipc'

export type { EnvironmentInfo }

export const getEnvironment = async (key: SessionKey): Promise<EnvironmentInfo | { error: string }> =>
  window.pi.getEnvironment(key)

type Command =
  | { type: 'get_session_stats' }
  | { type: 'get_state' }
  | { type: 'get_commands' }
  | { type: 'compact' }
  | { type: 'set_auto_compaction'; enabled: boolean }

export const send = async <T>(key: SessionKey, command: Command): Promise<RpcResult<T>> => window.pi.send<T>(key, command)
