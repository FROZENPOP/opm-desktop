import { firstChars } from '../text'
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

const W = String.raw`[\p{L}\p{M}\p{N}_]`
/** Where a full path begins: a file: address, a drive, someone's home folder, a variable, a share or a slash. Not inside
 * a word (and/or, 1/2), a relative path, a price ($/day) or a web address. Reads the same with and without the i flag. */
const START = String.raw`(?:(?<!${W})(?:[Ff][Ii][Ll][Ee]:[\\/]+(?:[A-Za-z]:[\\/]+)?|(?:[A-Za-z]:[\\/]+|[C-Zc-z]:(?=[^\s\\/:]+\\))|~(?:[\p{L}_][\p{L}\p{M}\p{N}._-]*)?[\\/]+|\$(?:[Ee][Nn][Vv]:|\{)?[A-Za-z_]\w*\}?[\\/]+|%[A-Za-z_][\w()]*%[\\/]+)|(?<![\p{L}\p{M}\p{N}\p{Sc}_.~%\\/:])[\\/]+|(?<=:)(?:[\\]+|/(?!/)))(?=[^\s\\/])`
const QUOTED = new RegExp(String.raw`(["'“‘])${START}[^"'”’\n]*["'”’]`, 'giu')
// Folders and files have spaces in their names, so what follows goes along: a word with a slash in it; and words up to
// one that ends in .jsonl, unless another path begins there, or a file's ending or a comma shows that the path was over.
const NEXT = String.raw`(?<![,;:!?)\]}>"'”’]|\.\p{L}[\p{L}\p{N}]{0,4})[ \t]+(?!${START})`
const PATH = new RegExp(
  String.raw`${START}\S*(?:[ \t]+[^\s\\/]*[\\/]\S*)*(?:(?:${NEXT}\S+)*?${NEXT}[^\s\\/]*[\\/]\S*?\.jsonl|(?:${NEXT}[^\s\\/]+?){1,2}?\.jsonl)?`,
  'giu'
)

/** The home folder as ~, however its slashes are written: its name may have a space, where a path would seem to end. */
function homeless(text: string, home: string): string {
  const parts = home.replace(/[\\/]+$/, '').split(/[\\/]+/)
  if (!parts.some(Boolean)) return text
  const known = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`[\\/]+`).replace(/^(\[\\\\\/\])\+/, '$1') // the slashes of file:// stay
  return text.replace(new RegExp(String.raw`${known}(?!${W}|-|\.${W})`, 'giu'), '~')
}

/**
 * A sentence for the phone without the file it is about: that says where and under what name the computer keeps it, and
 * nothing the owner can use. Only the start of the text is read, so no pattern here runs over much.
 */
export function withoutPaths(text: string, file?: string, home = ''): string {
  const name = file?.split(/[\\/]/).pop()
  const without = (t: string, known?: string): string => (known ? t.split(known).join('the file') : t)
  const t = homeless(without(without(firstChars(text, 1000), file && `file://${file}`), file), home)
    .replace(/\b(E[A-Z0-9]{2,}): ([^,\n]+), [^\n]*/g, '$2 ($1)') // Node's own: the reason, then the call and its paths
    .replace(QUOTED, 'the file')
    .replace(PATH, (p) => `the file${/[)\]>},.;:!?]*$/.exec(p)![0]}`)
  return without(t, name).replace(/["'“‘]the file["'”’]/g, 'the file')
}

// A folder's name may have spaces here too, but ordinary words have a slash as well (and/or, 1/2): only one with a
// capital goes along.
const IN_TITLE = new RegExp(String.raw`${START}\S*(?:${NEXT}\p{Lu}[^\s\\/]*[\\/]\S*)*`, 'gu')

/** A session's title inside such a sentence: whole, but only the end of a path in it, so its row can still be found. A
 * single word behind a slash is a command (/review), not a path. */
export function titleWithoutPaths(title: string, home = ''): string {
  return homeless(firstChars(title, 1000), home).replace(IN_TITLE, (p) => (/^\/[^\s\\/]*(?:\s|$)/.test(p) ? p : `…/${/([^\\/]*)[\\/]*$/.exec(p)![1]}`))
}
