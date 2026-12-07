import type { SessionSummary } from '../../shared/ipc'

// Stub: the sidebar task replaces this module.
export async function listSessions(): Promise<SessionSummary[]> {
  return []
}

export async function renameSession(_file: string, _name: string): Promise<void> {
  throw new Error('Not implemented yet')
}

export async function deleteSession(_file: string): Promise<void> {
  throw new Error('Not implemented yet')
}
