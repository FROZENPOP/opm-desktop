import { scrub } from './projection'

/**
 * Why something failed, for a person: `permission denied (EACCES)` from a system error, without the path it names;
 * anything else as its first line.
 */
export function reasonOf(e: unknown, home = ''): string {
  let err = e
  while (err instanceof Error && err.cause instanceof Error) err = err.cause
  const message = err instanceof Error ? err.message : String(err)
  const sys = /(?:^|\s)(E[A-Z0-9]+): ([^,\n]+)/.exec(message)
  return sys ? `${sys[2].trim()} (${sys[1]})` : scrub(message, home)
}
