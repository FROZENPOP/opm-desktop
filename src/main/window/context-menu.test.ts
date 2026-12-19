import { describe, expect, it, vi } from 'vitest'
import { contextMenuTemplate, type MenuParams } from './context-menu'

const flags = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true, canSelectAll: true, canDelete: false, canEditRichly: false }
const params = (p: Partial<MenuParams>): MenuParams => ({ isEditable: false, selectionText: '', linkURL: '', editFlags: flags, ...p })
const shape = (p: Partial<MenuParams>): string[] =>
  contextMenuTemplate(params(p), () => {}).map((i) => (i.type === 'separator' ? '-' : `${i.label}${i.enabled === false ? ' (off)' : ''}`))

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
    expect(contextMenuTemplate(params({ isEditable: true }), () => {}).map((i) => i.role)).toEqual(['cut', 'copy', 'paste', undefined, 'selectAll'])
  })
  it('a plain selection: Copy', () => {
    expect(shape({ selectionText: 'some text' })).toEqual(['Copy'])
    expect(shape({ selectionText: '   ' })).toEqual([])
  })
  it('an http link: Copy link, which copies the URL', () => {
    const copy = vi.fn()
    const items = contextMenuTemplate(params({ linkURL: 'https://example.com/a' }), copy)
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
