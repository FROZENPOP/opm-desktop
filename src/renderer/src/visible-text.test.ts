import { expect, it } from 'vitest'
import { visibleLines, visiblePath, visibleText } from './visible-text'

const s = String.fromCodePoint

it.each([
  ['a bidi mark', `bidi${s(0x202e)}gnp.exe`, 'bidi⟨U+202E⟩gnp.exe'],
  ['a line break', '/a\n/b\r', '/a⟨U+000A⟩/b⟨U+000D⟩'],
  ['a tab, and other controls', `a\tb${s(0x1b)}[2J`, 'a⟨tab⟩b⟨U+001B⟩[2J'],
  ['no width', `a${s(0x200b)}b${s(0xfeff)}${s(0x2060)}${s(0xad)}`, 'a⟨U+200B⟩b⟨U+FEFF⟩⟨U+2060⟩⟨U+00AD⟩'],
  ['another space', `a${s(0xa0)}b${s(0x202f)}c${s(0x3000)}`, 'a⟨U+00A0⟩b⟨U+202F⟩c⟨U+3000⟩'],
  ['ends of lines and paragraphs', `a${s(0x2028)}b${s(0x2029)}`, 'a⟨U+2028⟩b⟨U+2029⟩'],
  ['fillers and tags', `${s(0x3164)}${s(0x2800)}${s(0xe0041)}`, '⟨U+3164⟩⟨U+2800⟩⟨U+E0041⟩'],
  ['private and half ones', `${s(0xe000)}\ud800x`, '⟨U+E000⟩⟨U+D800⟩x'],
  ['a mark on nothing', `${s(0x301)}a /${s(0x301)}`, `⟨U+0301⟩a /${s(0x301)}`],
  ['a mark after a space', ` ${s(0x301)}`, ' ⟨U+0301⟩'],
  ['piled up marks', `a${s(0x301).repeat(4)}`, `a${s(0x301).repeat(2)}⟨U+0301⟩⟨U+0301⟩`],
  ['a long gap', `a${' '.repeat(41)}b`, 'a⟨41 spaces⟩b']
])('%s is spelled out', (_, text, seen) => expect(visibleText(text)).toBe(seen))

it.each(['C:\\Users\\Some One\\my  app', '/Users/zoë/Büro', `/e${s(0x301)}te${s(0x301)}`, '/作業/אבג/📁', `a${' '.repeat(40)}b`, ''])('%j stays as it is', (text) =>
  expect(visibleText(text)).toBe(text)
)

it("a command's lines stay lines, and show where they end; bash takes the \\r of Windows' as part of it", () => {
  expect(visibleLines('ls\r\nrm x\n', true)).toBe('ls↵\nrm x↵\n')
  expect(visibleLines('ls\r\nrm x', false)).toBe('ls⟨U+000D⟩↵\nrm x')
})

it.each([
  ['/a/b', '/a/b'],
  [`C:\\w\\${s(0x202e)}ppa`, 'C:\\w\\⟨U+202E⟩ppa'],
  ['/w/שלום/x', '{/[w}/[שלום}/[x}}'],
  ['C:\\مرحبا\\שלום', '{[C:}\\[مرحبا}\\[שלום}}'],
  [`/ש${s(0x202e)}ם`, '{/[ש{⟨U+202E⟩}ם}}']
])('%j: its parts stay apart when one is read from right to left', (path, seen) => {
  const marks = visiblePath(path).replaceAll('\u2066', '{').replaceAll('\u2068', '[').replaceAll('\u2069', '}')
  expect(marks).toBe(seen)
})
