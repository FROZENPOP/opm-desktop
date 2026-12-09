import type { Attachment } from './attachments'

/**
 * Unsent text and attachments per session, so switching sessions and back keeps them. The composer drops an entry
 * when its session closes.
 */
export const drafts = new Map<string, { text: string; attachments: Attachment[] }>()
