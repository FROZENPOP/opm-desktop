import { describe, expect, it, vi } from 'vitest'
import { contextMenuTemplate, type MenuParams } from './context-menu'

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true, canDelete: false, canEditRichly: false }
const params = (p: Partial<MenuParams>): MenuParams => ({
  isEditable: false,
  selectionText: '',
  linkURL: '',
  editFlags: flags,
  misspelledWord: '',
  dictionarySuggestions: [],
  ...p
})
const none = { copyText: () => {}, replaceMisspelling: () => {} }
const shape = (p: Partial<MenuParams>): string[] =>
  contextMenuTemplate(params(p), none).map((i) => (i.type === 'separator' ? '-' : `${i.label}${i.enabled === false ? ' (off)' : ''}`))

describe('contextMenuTemplate', () => {
  it('a text field without a selection: Cut and Copy off', () => {
    expect(shape({ isEditable: true })).toEqual(['Cut (off)', 'Copy (off)', 'Paste', '-', 'Select all'])
  })
  it('a text field with a selection: all on', () => {
    expect(shape({ isEditable: true, selectionText: 'hi', editFlags: { ...flags, canCut: true, canCopy: true } })).toEqual([
      'Cut',
      'Copy',
      'Paste',
      '-',
      'Select all'
    ])
  })
  it('the edit items use roles, so Electron does the editing', () => {
    expect(contextMenuTemplate(params({ isEditable: true }), none).map((i) => i.role)).toEqual(['cut', 'copy', 'paste', undefined, 'selectAll'])
  })
  it('a misspelled word: up to 5 suggestions first, then a separator; a click replaces the word', () => {
    const replace = vi.fn()
    const p = params({ isEditable: true, misspelledWord: 'wrold', dictionarySuggestions: ['world', 'word', 'wold', 'would', 'wroth', 'weld'] })
    const items = contextMenuTemplate(p, { ...none, replaceMisspelling: replace })
    expect(items.map((i) => (i.type === 'separator' ? '-' : i.label))).toEqual([
      'world',
      'word',
      'wold',
      'would',
      'wroth',
      '-',
      'Cut',
      'Copy',
      'Paste',
      '-',
      'Select all'
    ])
    items[1].click?.({} as never, undefined, {} as never)
    expect(replace).toHaveBeenCalledWith('word')
  })
  it('a misspelled word with no suggestions, or suggestions without a misspelled word: no suggestion rows', () => {
    expect(shape({ isEditable: true, misspelledWord: 'qzx' })[0]).toBe('Cut (off)')
    expect(shape({ isEditable: true, dictionarySuggestions: ['x'] })[0]).toBe('Cut (off)')
  })
  it('a plain selection: Copy', () => {
    expect(shape({ selectionText: 'some text' })).toEqual(['Copy'])
    expect(shape({ selectionText: '   ' })).toEqual([])
  })
  it('an http link: Copy link, which copies the URL', () => {
    const copy = vi.fn()
    const items = contextMenuTemplate(params({ linkURL: 'https://example.com/a' }), { ...none, copyText: copy })
    expect(items.map((i) => i.label)).toEqual(['Copy link'])
    items[0].click?.({} as never, undefined, {} as never)
    expect(copy).toHaveBeenCalledWith('https://example.com/a')
    expect(shape({ linkURL: 'http://x.test/', selectionText: 'x' })).toEqual(['Copy', '-', 'Copy link'])
  })
  it('a non-web link: nothing', () => {
    expect(shape({ linkURL: 'file:///C:/x.txt' })).toEqual([])
    expect(shape({ linkURL: 'javascript:alert(1)' })).toEqual([])
  })
  it('nothing to offer: no items, so no menu', () => {
    expect(shape({})).toEqual([])
  })
})
