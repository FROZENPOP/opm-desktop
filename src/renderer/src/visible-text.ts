// Text the way a person has to see it before allowing it, by the phone's rules (ios/OPMRemote/Model/VisibleText.swift):
// every character that is invisible, or that changes the direction of what follows, is spelled out.

/** Controls, formats (bidi marks, joiners), unassigned and private ones, fillers, and every space but the plain one. */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u
const MARK = /[\p{Mn}\p{Me}]/u
/** More spaces in a row would push the rest out of sight; more marks on one character pile up over other text. */
const LONGEST_GAP = 40
const MOST_MARKS = 2

const code = (c: string): string => (c === '\t' ? '⟨tab⟩' : `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`)

/** For a name or a path, which has no lines: a line break is spelled out too. */
export function visibleText(text: string): string {
  let out = ''
  let marks: number | undefined // on the last character; undefined when there is none they could sit on
  for (const [part] of text.matchAll(/ +|[^ ]/gu)) {
    const hidden = HIDDEN.test(part)
    if (part[0] === ' ') {
      out += part.length > LONGEST_GAP ? `⟨${part.length} spaces⟩` : part
      marks = undefined
    } else if (hidden || (MARK.test(part) && !(marks !== undefined && marks < MOST_MARKS))) {
      out += code(part)
      marks = undefined
    } else {
      out += part
      marks = MARK.test(part) ? marks! + 1 : 0
    }
  }
  return out
}

/** For a command or a message: the end of a line shows as one, so that it isn't taken for a line that was too long.
 * `crlf`: Windows' "\r\n" is one end of a line; bash takes the "\r" as part of the command. */
export const visibleLines = (text: string, crlf: boolean): string =>
  text
    .split(crlf ? /\r?\n/ : '\n')
    .map(visibleText)
    .join('↵\n')
