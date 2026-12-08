// The window.pi calls the panels make: getEnvironment, and `send` for five read-mostly Pi commands only.
// ponytail: getEnvironment and EnvironmentInfo are typed here until skeleton-v2 merges; then take shared/ipc's.
import type { RpcResult, SessionKey } from '../../../../shared/ipc'

export interface EnvironmentInfo {
  cwd: string
  git?: { branch: string; changedFiles: number }
  piVersion?: string
  providers: {
    name: string
    baseUrl?: string
    api?: string
    models: string[]
  }[]
}

type V2 = {
  getEnvironment(key: SessionKey): Promise<EnvironmentInfo | { error: string }>
}

export const getEnvironment = async (key: SessionKey): Promise<EnvironmentInfo | { error: string }> =>
  (window.pi as unknown as V2).getEnvironment(key)

type Command =
  | { type: 'get_session_stats' }
  | { type: 'get_state' }
  | { type: 'get_commands' }
  | { type: 'compact' }
  | { type: 'set_auto_compaction'; enabled: boolean }

export const send = async <T>(key: SessionKey, command: Command): Promise<RpcResult<T>> =>
  window.pi.send<T>(key, command)
