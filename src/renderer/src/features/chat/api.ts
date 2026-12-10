// The window.pi calls the app's slash commands make: Pi queries that change nothing (the store owns the commands that
// do) and main's export dialog, Show in folder, clipboard and quit.
import type { RpcResult, SessionKey } from '../../../../shared/ipc'
import { errorMessage } from '../../store'

export interface ForkMessage {
  entryId: string
  text: string
}

/** A session entry as get_tree gives it; only message entries are shown. */
export interface TreeEntry {
  type: string
  id: string
  parentId: string | null
  timestamp: string
  message?: { role: string; content?: unknown; timestamp?: number }
}
export interface TreeNode {
  entry: TreeEntry
  children: TreeNode[]
}

type Query =
  | { type: 'get_fork_messages' }
  | { type: 'get_tree' }
  | { type: 'get_last_assistant_text' }
  | { type: 'export_html'; outputPath: string }

async function ask<T>(key: SessionKey, command: Query): Promise<T> {
  let r: RpcResult<T>
  try {
    r = await window.pi.send<T>(key, command)
  } catch (e) {
    throw new Error(errorMessage(e), { cause: e })
  }
  if (!r.ok) throw new Error(r.error)
  return r.data
}

export const forkMessages = async (key: SessionKey): Promise<ForkMessage[]> =>
  (await ask<{ messages: ForkMessage[] }>(key, { type: 'get_fork_messages' })).messages
export const sessionTree = (key: SessionKey): Promise<{ tree: TreeNode[]; leafId: string | null }> =>
  ask(key, { type: 'get_tree' })
export const lastReply = async (key: SessionKey): Promise<string | null> =>
  (await ask<{ text: string | null }>(key, { type: 'get_last_assistant_text' })).text
export const exportHtml = async (key: SessionKey, outputPath: string): Promise<string> =>
  (await ask<{ path: string }>(key, { type: 'export_html', outputPath })).path

/** Rejects with a readable message when main is missing the channel or refuses. */
async function host<T>(call: () => Promise<T> | undefined): Promise<T> {
  try {
    const p = call()
    if (!p) throw new Error("This build can't do that.")
    return await p
  } catch (e) {
    throw new Error(errorMessage(e), { cause: e })
  }
}
export const saveHtmlDialog = (name: string): Promise<string | null> => host(() => window.pi.saveHtmlDialog?.(name))
export const showInFolder = (path: string): Promise<void> => host(() => window.pi.showInFolder?.(path))
export const copyText = (text: string): Promise<void> => host(() => window.pi.copyText?.(text))
