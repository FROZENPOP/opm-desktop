// Pi runs a message that starts with "/" as an extension command (even mid-run: `/opm-permissions full` would raise
// the phone's own permission level), a skill (`/skill:name`) or a prompt template. None of them may come from the phone.

/**
 * Everything that can sit unseen before the first word: white space of every kind, control and format characters
 * (zero-width space and joiners, word joiner, BOM, bidi marks, soft hyphen), other default-ignorable code points
 * (variation selectors, Hangul fillers, tags) and combining marks, which have nothing to attach to there.
 */
const INVISIBLE = /^[\s\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{M}]+/u

/**
 * True when the message's first word, after every kind of leading white space and invisible character, is "/" and a
 * name with no second slash (so `/usr/bin/env` is a path, not a command). Pi's own test is `text.startsWith("/")`, with
 * the command name ending at the first space; this refuses a superset of that.
 */
export function isSlashCommand(text: string): boolean {
  const rest = text.replace(INVISIBLE, '')
  if (!rest.startsWith('/')) return false
  const word = rest.split(/[\s\p{Zs}\p{Zl}\p{Zp}]/u, 1)[0]
  const name = word.slice(1)
  return name.length > 0 && !name.includes('/')
}

export const SLASH_REFUSED = "Commands can't be run from the phone."
