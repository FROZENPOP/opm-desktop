import { describe, expect, it } from 'vitest'
import { SHORTCUTS } from './features/chat/hotkeys'
import { hasMod, keyLabel } from './platform'

const MAC = true
const WINDOWS = false
const held = (ctrlKey: boolean, metaKey: boolean): { ctrlKey: boolean; metaKey: boolean } => ({ ctrlKey, metaKey })

describe('hasMod', () => {
  it('macOS: Cmd without Ctrl', () => {
    expect(hasMod(held(false, true), MAC)).toBe(true)
    expect(hasMod(held(true, false), MAC)).toBe(false)
    expect(hasMod(held(true, true), MAC)).toBe(false)
    expect(hasMod(held(false, false), MAC)).toBe(false)
  })
  it('Windows: Ctrl without the Windows key', () => {
    expect(hasMod(held(true, false), WINDOWS)).toBe(true)
    expect(hasMod(held(false, true), WINDOWS)).toBe(false)
    expect(hasMod(held(true, true), WINDOWS)).toBe(false)
    expect(hasMod(held(false, false), WINDOWS)).toBe(false)
  })
})

describe('keyLabel', () => {
  it('macOS: every shortcut in the list, spelled the Mac way', () => {
    expect(SHORTCUTS.map((s) => keyLabel(s.keys, MAC))).toEqual([
      'Enter',
      'Shift+Enter',
      'Option+Enter',
      'Esc',
      '/',
      '⌘N',
      '⌘F',
      '⌘K',
      '⌘B',
      '⌘J',
      '⌘,',
      '⌘= / ⌘-',
      '⌘0'
    ])
    expect(keyLabel('New session (Ctrl+N)', MAC)).toBe('New session (⌘N)')
  })
  it('Windows: unchanged', () => {
    for (const { keys } of SHORTCUTS) expect(keyLabel(keys, WINDOWS)).toBe(keys)
    expect(keyLabel('New session (Ctrl+N)', WINDOWS)).toBe('New session (Ctrl+N)')
  })
})
