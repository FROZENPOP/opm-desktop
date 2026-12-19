import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron'
import { isExternalUrl } from '../web-preferences'

export type MenuParams = Pick<
  ContextMenuParams,
  'isEditable' | 'selectionText' | 'linkURL' | 'editFlags' | 'misspelledWord' | 'dictionarySuggestions'
>

export interface MenuActions {
  copyText(text: string): void
  replaceMisspelling(word: string): void
}

/**
 * The right-click menu for what was clicked. A text field: Cut, Copy, Paste and Select all, each enabled only when it
 * applies, after up to 5 suggestions for a misspelled word. Selected text elsewhere: Copy. An http(s) link:
 * Copy link. Nothing to offer: an empty list, so no menu.
 */
export function contextMenuTemplate(p: MenuParams, actions: MenuActions): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  if (p.isEditable) {
    const suggestions = p.misspelledWord ? p.dictionarySuggestions.slice(0, 5) : []
    for (const word of suggestions) items.push({ label: word, click: () => actions.replaceMisspelling(word) })
    if (suggestions.length > 0) items.push({ type: 'separator' })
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
    items.push({ label: 'Copy link', click: () => actions.copyText(p.linkURL) })
  }
  return items
}
