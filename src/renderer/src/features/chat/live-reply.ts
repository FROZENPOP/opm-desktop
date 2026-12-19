import { createContext } from 'react'

/**
 * True inside a reply that streamed in this view. Its code blocks remount when the reply ends (the final full parse),
 * so they start highlighted when they can, never plain. Elsewhere (opening a long session) blocks highlight after
 * the first paint, as before.
 */
export const LiveReplyContext = createContext(false)
