// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, ThemeMode } from '../../../../shared/ipc'
import { SettingsDialog } from './settings-dialog'

let getTheme: ReturnType<typeof vi.fn<NonNullable<PiApi['getTheme']>>>
let setTheme: ReturnType<typeof vi.fn<NonNullable<PiApi['setTheme']>>>
let onClose: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  getTheme = vi.fn(async (): Promise<ThemeMode> => 'light')
  setTheme = vi.fn(async () => {})
  onClose = vi.fn()
  vi.stubGlobal('pi', { getTheme, setTheme })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Renders the dialog behind an opener button that has focus, and waits for the stored theme. */
async function open(): Promise<{ opener: HTMLElement; unmount: () => void }> {
  render(<button type="button">opener</button>)
  const opener = screen.getByRole('button', { name: 'opener' })
  opener.focus()
  let unmount = (): void => {}
  await act(async () => void (unmount = render(<SettingsDialog onClose={onClose} />).unmount))
  return { opener, unmount }
}
const radio = (name: string): HTMLElement => screen.getByRole('radio', { name })
const checked = (): string[] => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent ?? '')

describe('Settings dialog', () => {
  it('is a modal dialog labelled Settings with a General section and a Theme radiogroup', async () => {
    await open()
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.activeElement).toBe(dialog)
    expect(screen.getByRole('region', { name: 'General' })).toBeTruthy()
    const group = screen.getByRole('radiogroup', { name: 'Theme' })
    expect(group.textContent).toBe('SystemLightDark')
    expect(screen.getByText('System follows Windows')).toBeTruthy()
    expect(group.querySelectorAll('svg')).toHaveLength(3) // Monitor, Sun, Moon
  })

  it('shows the stored mode checked and makes it the Tab stop', async () => {
    await open()
    expect(getTheme).toHaveBeenCalledTimes(1)
    expect(checked()).toEqual(['Light'])
    expect(radio('Light').tabIndex).toBe(0)
    expect(radio('System').tabIndex).toBe(-1)
    expect(radio('Dark').tabIndex).toBe(-1)
  })

  it('a click picks a mode and calls setTheme', async () => {
    await open()
    await act(async () => void fireEvent.click(radio('Dark')))
    expect(setTheme).toHaveBeenCalledWith('dark')
    expect(checked()).toEqual(['Dark'])
    await act(async () => void fireEvent.click(radio('Dark')))
    expect(setTheme).toHaveBeenCalledTimes(1) // the checked one again: nothing to do
  })

  it('arrow keys move focus and select, wrapping; Home and End jump', async () => {
    await open()
    radio('Light').focus()
    const key = async (k: string): Promise<void> => act(async () => void fireEvent.keyDown(document.activeElement!, { key: k }))
    await key('ArrowRight')
    expect(document.activeElement).toBe(radio('Dark'))
    expect(checked()).toEqual(['Dark'])
    await key('ArrowDown')
    expect(document.activeElement).toBe(radio('System')) // wraps
    await key('ArrowLeft')
    expect(document.activeElement).toBe(radio('Dark'))
    await key('ArrowUp')
    expect(document.activeElement).toBe(radio('Light'))
    await key('Home')
    expect(checked()).toEqual(['System'])
    await key('End')
    expect(checked()).toEqual(['Dark'])
    expect(setTheme.mock.calls.map((c) => c[0])).toEqual(['dark', 'system', 'dark', 'light', 'system', 'dark'])
  })

  it('a pick made before getTheme answers is kept', async () => {
    let answer: (m: ThemeMode) => void = () => {}
    getTheme.mockReturnValueOnce(new Promise<ThemeMode>((r) => (answer = r)))
    render(<SettingsDialog onClose={onClose} />)
    await act(async () => void fireEvent.click(radio('Dark')))
    await act(async () => answer('light'))
    expect(checked()).toEqual(['Dark'])
    expect(setTheme).toHaveBeenCalledWith('dark')
  })

  it('a failed setTheme shows its message', async () => {
    setTheme.mockRejectedValueOnce(new Error("The theme changed, but it couldn't be saved for next time: EPERM"))
    await open()
    await act(async () => void fireEvent.click(radio('Dark')))
    expect(screen.getByRole('alert').textContent).toMatch(/couldn't be saved.*EPERM/)
    expect(checked()).toEqual(['Dark']) // it still applied
  })

  it('a failed getTheme shows its message', async () => {
    getTheme.mockRejectedValueOnce(new Error('no main'))
    await open()
    expect(screen.getByRole('alert').textContent).toBe("Couldn't read the theme: no main")
  })

  it('without getTheme/setTheme the radios are disabled and say why', async () => {
    vi.stubGlobal('pi', {})
    await open()
    expect(screen.getAllByRole('radio').every((r) => (r as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.getByText(/Theme settings aren't available/)).toBeTruthy()
  })

  it('Tab and Shift+Tab stay inside', async () => {
    await open()
    const close = screen.getByRole('button', { name: 'Close settings' })
    radio('Light').focus()
    act(() => void fireEvent.keyDown(radio('Light'), { key: 'Tab' }))
    expect(document.activeElement).toBe(close)
    act(() => void fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }))
    expect(document.activeElement).toBe(radio('Light'))
    screen.getByRole('dialog').focus()
    act(() => void fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true }))
    expect(document.activeElement).toBe(radio('Light'))
  })

  it('General has Instructions under Theme; Tab wraps from Load from file… to the ×', async () => {
    const setInstructions = vi.fn(async () => {})
    vi.stubGlobal('pi', {
      getTheme,
      setTheme,
      getInstructions: async () => ({ path: 'C:\\a\\AGENTS.md', text: '' }),
      setInstructions,
      loadInstructionsFile: async () => null
    })
    const { unmount } = await open()
    const general = screen.getByRole('region', { name: 'General' })
    const labels = [...general.querySelectorAll('[class*="rowLabel"]')].map((l) => l.textContent)
    expect(labels).toEqual(['Theme', 'Instructions'])
    const load = screen.getByRole('button', { name: 'Load from file…' })
    const close = screen.getByRole('button', { name: 'Close settings' })
    load.focus()
    act(() => void fireEvent.keyDown(load, { key: 'Tab' }))
    expect(document.activeElement).toBe(close)
    act(() => void fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }))
    expect(document.activeElement).toBe(load)
    // Closing Settings saves typed text.
    fireEvent.change(screen.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'typed' } })
    unmount()
    expect(setInstructions).toHaveBeenCalledWith('typed')
  })

  it.each([
    ['Esc',() => fireEvent.keyDown(radio('Light'), { key: 'Escape' })],
    ['the ×', () => fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))],
    ['a backdrop click', () => fireEvent.mouseDown(screen.getByTestId('settings-backdrop'))]
  ])('%s closes it', async (_, act_) => {
    await open()
    act(() => void act_())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a click inside the dialog does not close it', async () => {
    await open()
    fireEvent.mouseDown(screen.getByRole('dialog'))
    fireEvent.mouseDown(screen.getByText('System follows Windows'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('focus returns to the opener on close', async () => {
    const { opener, unmount } = await open()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    act(() => unmount())
    expect(document.activeElement).toBe(opener)
  })
})
