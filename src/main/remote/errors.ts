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

/**
 * A sentence for the phone without the file it is about: that says where and under what name the computer keeps it, and
 * nothing the owner can use. Only the start of the text is read, so no pattern here runs over much.
 */
export function withoutPaths(text: string, file?: string): string {
  const name = file?.split(/[\\/]/).pop()
  const without = (t: string, known?: string): string => (known ? t.split(known).join('the file') : t)
  const t = without(text.slice(0, 1000), file)
    .replace(/\b(E[A-Z0-9]{2,}): ([^,\n]+), [^\n]*/g, '$2 ($1)') // Node's own: the reason, then the call and its paths
    .replace(/(["'“‘])(?:~|[A-Za-z]:)?[\\/][^"'”’\n]*["'”’]/g, 'the file')
    .replace(/(^|[\s(])(?:~|[A-Za-z]:)?[\\/][^\s/\\][^\n]*\.jsonl/g, '$1the file')
    .replace(/(^|[\s(])(?:~|[A-Za-z]:)?[\\/][^\s/\\]\S*/g, '$1the file')
  return without(t, name).replace(/["'“‘]the file["'”’]/g, 'the file')
}
