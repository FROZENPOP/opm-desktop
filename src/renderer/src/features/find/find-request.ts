// Ctrl+F's route from the shell's shortcut handler to the conversation on screen, if there is one.

let listener: (() => void) | undefined

/** The transcript on screen registers here; the returned function unregisters it. */
export function onFindRequest(fn: () => void): () => void {
  listener = fn
  return () => {
    if (listener === fn) listener = undefined
  }
}

/** Opens (or refocuses) the find bar; with no conversation on screen, does nothing. */
export function requestFind(): void {
  listener?.()
}
