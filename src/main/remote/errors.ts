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

/** Where a full path begins: a file: address, a drive, the home folder, a share or a slash. Not inside a word (and/or,
 * 1/2), a relative path or a web address. */
const START = String.raw`(?:(?<![\p{L}\p{M}\p{N}_])(?:file:[\\/]+(?:[A-Za-z]:[\\/]+)?|[A-Za-z]:[\\/]+|~[\\/]+)|(?<![\p{L}\p{M}\p{N}_.~\\/:])[\\/]+|(?<=:)(?:[\\]+|/(?!/)))(?=[^\s\\/])`
const QUOTED = new RegExp(String.raw`(["'“‘])${START}[^"'”’\n]*["'”’]`, 'giu')
const SESSION = new RegExp(String.raw`${START}[^\n]*\.jsonl`, 'giu')
// A word with a slash in it that follows goes along: folders have spaces in their names.
const PATH = new RegExp(String.raw`${START}\S*(?:[ \t]+[^\s\\/]*[\\/]\S*)*`, 'giu')

/**
 * A sentence for the phone without the file it is about: that says where and under what name the computer keeps it, and
 * nothing the owner can use. Only the start of the text is read, so no pattern here runs over much.
 */
export function withoutPaths(text: string, file?: string): string {
  const name = file?.split(/[\\/]/).pop()
  const without = (t: string, known?: string): string => (known ? t.split(known).join('the file') : t)
  const t = without(without(text.slice(0, 1000), file && `file://${file}`), file)
    .replace(/\b(E[A-Z0-9]{2,}): ([^,\n]+), [^\n]*/g, '$2 ($1)') // Node's own: the reason, then the call and its paths
    .replace(QUOTED, 'the file')
    .replace(SESSION, 'the file')
    .replace(PATH, (p) => `the file${/[)\]>},.;:!?]*$/.exec(p)![0]}`)
  return without(t, name).replace(/["'“‘]the file["'”’]/g, 'the file')
}
