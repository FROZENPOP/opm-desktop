import { samePath } from '../sidebar/sessions'
import type { Attachment } from './attachments'

export interface Draft {
  text: string
  attachments: Attachment[]
}

/**
 * Unsent text and attachments per session, so switching sessions and back keeps them. The composer drops an entry
 * when its session closes.
 */
export const drafts = new Map<string, Draft>()

// The drafts of sessions that left the window with one, by file, with the session's title: opened again, it has its draft.
const kept = new Map<string, { draft: Draft; title: string }>()

/** Before a session leaves the window: archived, deleted, or its Pi went to another one. True when it had a draft. */
export function keepDraft(key: string, file: string, title: string): boolean {
  const draft = drafts.get(key)
  drafts.delete(key)
  if (draft) keepFor(file, draft, title)
  return draft !== undefined
}

const both = (a: Draft | undefined, b: Draft): Draft => ({
  text: [a?.text, b.text].filter(Boolean).join('\n'),
  attachments: [...(a?.attachments ?? []), ...b.attachments.filter((x) => !a?.attachments.includes(x))]
})
/** Several messages in one box, in order. */
export const joined = (list: Draft[]): Draft => list.reduce<Draft>(both, { text: '', attachments: [] })
/** Adds to the draft of an open session. */
export const addDraft = (key: string, d: Draft): void => void drafts.set(key, both(drafts.get(key), d))
/** Adds to what a conversation that isn't open is opened with. */
export const keepFor = (file: string, d: Draft, title: string): void =>
  void kept.set(samePath(file), { draft: both(kept.get(samePath(file))?.draft, d), title })

/** What the composer starts with: the session's own draft, or the one it left the window with. */
export function draftFor(key: string, file?: string): Draft | undefined {
  const old = file === undefined ? undefined : kept.get(samePath(file))
  if (old) {
    kept.delete(samePath(file!))
    if (!drafts.has(key)) drafts.set(key, old.draft)
  }
  return drafts.get(key)
}

/** The draft of a session that is gone for good, and its title when the window no longer has the session. */
export function takeDraft(key: string | undefined, file: string): { draft?: Draft; title?: string } {
  const old = kept.get(samePath(file))
  kept.delete(samePath(file))
  const draft = key === undefined ? undefined : drafts.get(key)
  if (key !== undefined) drafts.delete(key)
  return { draft: draft ?? old?.draft, title: old?.title }
}

/** A closed session moved to another file. */
export function moveDraft(from: string, to: string): void {
  const old = kept.get(samePath(from))
  if (!old) return
  kept.delete(samePath(from))
  kept.set(samePath(to), old)
}
