// Shortening text without cutting a character in half. JavaScript counts an emoji as two units; half of one is no text,
// and the phone's decoder refuses a whole message that holds one.

/** Without the first half of a character at its end. */
export const withoutHalf = (s: string): string => (/[\ud800-\udbff]$/.test(s) ? s.slice(0, -1) : s)

/** At most the first `n` units. */
export const firstChars = (s: string, n: number): string => (s.length > n ? withoutHalf(s.slice(0, n)) : s)

/** At most the last `n` units. */
export const lastChars = (s: string, n: number): string => (s.length > n ? s.slice(s.length - n).replace(/^[\udc00-\udfff]/, '') : s)

/** The text, or its start and … when it is longer than `max`. */
export const shorten = (s: string, max: number): string => (s.length > max ? `${firstChars(s, max - 1)}…` : s)

/**
 * JSON text with every half character replaced by the mark for an unreadable one: Pi's text and files can hold some of
 * their own. JSON.stringify writes only those as \ud…; a backslash in the text itself is written as two.
 */
export const wholeJson = (json: string): string =>
  json.includes('\\ud') ? json.replace(/\\\\|\\ud[89a-f][0-9a-f]{2}/g, (m) => (m === '\\\\' ? m : '\ufffd')) : json
