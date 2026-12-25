import { expect, it } from 'vitest'
import { firstChars, lastChars, shorten, wholeJson, withoutHalf } from './text'

it('never leaves half a character where text is cut', () => {
  expect([firstChars('ab😀', 3), firstChars('ab😀', 4), firstChars('ab', 9)]).toEqual(['ab', 'ab😀', 'ab'])
  expect([lastChars('😀ab', 3), lastChars('😀ab', 4), lastChars('ab', 9)]).toEqual(['ab', '😀ab', 'ab'])
  expect([shorten('ab😀cd', 4), shorten('ab😀cd', 5), shorten('ab😀cd', 6)]).toEqual(['ab…', 'ab😀…', 'ab😀cd'])
  expect([withoutHalf('a\ud83d'), withoutHalf('a😀'), withoutHalf('')]).toEqual(['a', 'a😀', ''])
})

it('replaces only half characters in JSON, not text that looks like one', () => {
  const v = { half: 'a\ud83d', other: '\ude00b', whole: '😀', typed: '\\ud83d and \\\\ud83d', behind: '\\\ud83d', '\ud83d': 1 }
  expect(JSON.parse(wholeJson(JSON.stringify(v)))).toEqual({ half: 'a\ufffd', other: '\ufffdb', whole: '😀', typed: '\\ud83d and \\\\ud83d', behind: '\\\ufffd', '\ufffd': 1 })
})
