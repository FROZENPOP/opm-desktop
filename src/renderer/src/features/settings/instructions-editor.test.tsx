// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../../shared/ipc'
import { InstructionsEditor } from './instructions-editor'

type Fn<K extends keyof PiApi> = ReturnType<typeof vi.fn<NonNullable<PiApi[K]>>>
let getInstructions: Fn<'getInstructions'>
let setInstructions: Fn<'setInstructions'>
let loadInstructionsFile: Fn<'loadInstructionsFile'>

const PATH = 'C:\\tmp\\agent\\CLAUDE.md'

beforeEach(() => {
  vi.useFakeTimers()
  getInstructions = vi.fn(async () => ({ path: PATH, text: 'Be brief.' }))
  setInstructions = vi.fn(async () => {})
  loadInstructionsFile = vi.fn(async (): Promise<string | null> => null)
  vi.stubGlobal('pi', { getInstructions, setInstructions, loadInstructionsFile })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function open(): Promise<{ unmount: () => void }> {
  let unmount = (): void => {}
  await act(async () => void (unmount = render(<InstructionsEditor />).unmount))
  return { unmount }
}
const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Instructions' })
const type = (text: string): void => void fireEvent.change(box(), { target: { value: text } })
const wait = (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const status = (): string => screen.getByRole('status').textContent ?? ''

describe('Instructions', () => {
  it('autoFocus (/instructions) puts the caret at the end of the text once it has loaded', async () => {
    await act(async () => void render(<InstructionsEditor autoFocus />))
    expect(box()).toHaveFocus()
    expect(box().selectionStart).toBe('Be brief.'.length)
    cleanup()
    await open()
    expect(box()).not.toHaveFocus()
  })

  it("shows the file's text and path, with the hint", async () => {
    await open()
    expect(box().value).toBe('Be brief.')
    expect(box().disabled).toBe(false)
    expect(screen.getByText(PATH)).toBeTruthy()
    expect(screen.getByText(/Pi follows these in every folder, like an AGENTS.md or CLAUDE.md/)).toBeTruthy()
    expect(setInstructions).not.toHaveBeenCalled()
  })

  it('with no file: an empty box and the AGENTS.md path it will create; closing saves nothing', async () => {
    getInstructions.mockResolvedValueOnce({ path: 'C:\\tmp\\agent\\AGENTS.md', text: '' })
    const { unmount } = await open()
    expect(box().value).toBe('')
    expect(screen.getByText('C:\\tmp\\agent\\AGENTS.md')).toBeTruthy()
    fireEvent.blur(box())
    unmount()
    expect(setInstructions).not.toHaveBeenCalled()
  })

  it('saves 500 ms after typing stops, then shows Saved', async () => {
    await open()
    type('a')
    await wait(400)
    type('ab')
    await wait(400)
    expect(setInstructions).not.toHaveBeenCalled() // still typing
    await wait(100)
    expect(setInstructions).toHaveBeenCalledExactlyOnceWith('ab')
    expect(status()).toBe('Saved')
    await wait(1000)
    expect(setInstructions).toHaveBeenCalledTimes(1)
  })

  it('saves on blur at once, and on closing Settings', async () => {
    const { unmount } = await open()
    type('one')
    await act(async () => void fireEvent.blur(box()))
    expect(setInstructions).toHaveBeenLastCalledWith('one')
    fireEvent.blur(box())
    expect(setInstructions).toHaveBeenCalledTimes(1) // unchanged: nothing to save
    type('two')
    unmount()
    expect(setInstructions).toHaveBeenLastCalledWith('two')
    expect(setInstructions).toHaveBeenCalledTimes(2)
  })

  it('a failed save shows the error, keeps the text, and the next blur tries again', async () => {
    setInstructions.mockRejectedValueOnce(
      new Error("Error invoking remote method 'settings:set-instructions': Error: Couldn't save C:\\x\\AGENTS.md: EPERM")
    )
    await open()
    type('keep me')
    await act(async () => void fireEvent.blur(box()))
    expect(screen.getByRole('alert').textContent).toBe("Couldn't save C:\\x\\AGENTS.md: EPERM")
    expect(box().value).toBe('keep me')
    expect(status()).toBe('')
    await act(async () => void fireEvent.blur(box()))
    expect(setInstructions).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(status()).toBe('Saved')
  })

  it('Load from file… replaces the text and saves it; cancel changes nothing', async () => {
    await open()
    const load = screen.getByRole('button', { name: 'Load from file…' })
    await act(async () => void fireEvent.click(load))
    expect(box().value).toBe('Be brief.')
    expect(setInstructions).not.toHaveBeenCalled()
    loadInstructionsFile.mockResolvedValueOnce('# From a file\n')
    await act(async () => void fireEvent.click(load))
    expect(box().value).toBe('# From a file\n')
    expect(setInstructions).toHaveBeenCalledExactlyOnceWith('# From a file\n')
    expect(status()).toBe('Saved')
  })

  it('a file over 256 KB is refused with a readable message', async () => {
    loadInstructionsFile.mockRejectedValueOnce(
      new Error("Error invoking remote method 'settings:load-instructions-file': Error: big.md is over 256 KB. Pi's instructions must be 256 KB or less.")
    )
    await open()
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Load from file…' })))
    expect(screen.getByRole('alert').textContent).toBe("big.md is over 256 KB. Pi's instructions must be 256 KB or less.")
    expect(box().value).toBe('Be brief.')
    expect(setInstructions).not.toHaveBeenCalled()
  })

  it("a failed read disables editing and never saves over the file", async () => {
    getInstructions.mockRejectedValueOnce(new Error('EACCES'))
    const { unmount } = await open()
    expect(screen.getByRole('alert').textContent).toBe("Couldn't read the instructions: EACCES")
    expect(box().disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Load from file…' }) as HTMLButtonElement).disabled).toBe(true)
    unmount()
    expect(setInstructions).not.toHaveBeenCalled()
  })
})
