import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import { isExternalUrl } from '../web-preferences'

export type MenuParams = Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'linkURL' | 'editFlags'>

/**
 * The right-click menu for what was clicked. A text field: Cut, Copy, Paste and Select all, each enabled only when it
 * applies. Selected text elsewhere: Copy. An http(s) link: Copy link. Nothing to offer: an empty list, so no menu.
 */
export function contextMenuTemplate(p: MenuParams, copyText: (text: string) => void): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  if (p.isEditable) {
    items.push(
      { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
      { type: 'separator' },
      { label: 'Select all', role: 'selectAll', enabled: p.editFlags.canSelectAll }
    )
  } else if (p.selectionText.trim() !== '') {
    items.push({ label: 'Copy', role: 'copy' })
  }
  if (isExternalUrl(p.linkURL)) {
    if (items.length > 0) items.push({ type: 'separator' })
    items.push({ label: 'Copy link', click: () => copyText(p.linkURL) })
  }
  return items
}
