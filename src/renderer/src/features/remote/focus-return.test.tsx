// @vitest-environment jsdom
// What a pairing request leaves behind: where the focus goes, and what the keys and clicks meant for it can't do.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RemotePairRequest } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { ExtensionUiCard } from '../permissions'
import { usePending } from '../permissions/pending'
import { VoiceButton } from '../voice'
import { PairRequestHost } from '.'
import { AFTER_MS } from './focus-return'
import { ARM_MS } from './pair-request-dialog'

vi.mock('../voice/api', () => ({ voiceStatus: async () => ({ ready: true }), transcribe: async () => ({ text: 'hello world' }) }))
vi.mock('../voice/wav', () => ({ recordingToWav: async () => new ArrayBuffer(44) }))

let request: (r: RemotePairRequest) => void
let ended: (id: string) => void
let respond: ReturnType<typeof vi.fn<PiApi['respondExtensionUi']>>
let user: UserEvent

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  user = userEvent.setup({ delay: null })
  respond = vi.fn(async () => {})
  window.pi = {
    onRemotePairRequest: (cb: typeof request) => ((request = cb), () => {}),
    onRemotePairEnded: (cb: typeof ended) => ((ended = cb), () => {}),
    answerRemotePair: async (id: string) => ended(id),
    respondExtensionUi: respond
  } as unknown as PiApi
  usePiStore.setState({ sessions: { a: { ...emptySession('a', '/p'), status: 'running' } }, activeKey: 'a' })
  usePending.setState({ dialogs: {}, toasts: [] })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))
const pair = (id = '1'): void => act(() => request({ id, phone: 'P' }))
const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const box = (): HTMLElement => screen.getByRole('textbox', { name: 'Message' })

describe('over an approval card', () => {
  beforeEach(() => {
    render(
      <>
        <div>
          <ExtensionUiCard />
          <textarea aria-label="Message" />
        </div>
        <PairRequestHost />
      </>
    )
    act(() =>
      usePending.getState().add('a', { type: 'extension_ui_request', id: 'x', method: 'select', title: 'Allow bash: rm -rf build?', options: ['Allow once', 'Allow bash for this session', 'Deny'] })
    )
    button('Allow once').focus()
    pair()
    wait(ARM_MS)
  })
  const card = (): HTMLElement => screen.getByRole('dialog', { name: 'Allow bash: rm -rf build?' })

  it('Enter twice denies the phone and approves nothing: the card has the focus, not its button', async () => {
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(card()).toHaveFocus()
    await user.keyboard('{Enter}')
    wait(AFTER_MS)
    await user.keyboard('{Enter} ')
    expect(respond).not.toHaveBeenCalled()
  })

  it('the second half of a double click approves nothing; the next click does', async () => {
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Deny' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    fireEvent.click(button('Allow once'), { detail: 2 })
    expect(respond).not.toHaveBeenCalled()
    fireEvent.click(button('Allow once'), { detail: 1 })
    expect(respond).toHaveBeenCalledOnce()
  })

  it('a card that the phone answered meanwhile leaves the focus to the message box', async () => {
    act(() => usePending.getState().remove('a', 'x'))
    await user.keyboard('{Enter}')
    expect(box()).toHaveFocus()
  })
})

it('a key held down while the dialog closes does nothing in the message box; a new press does', async () => {
  const onKey = vi.fn()
  render(
    <>
      <textarea aria-label="Message" onKeyDown={(e) => onKey(e.key)} />
      <PairRequestHost />
    </>
  )
  box().focus()
  pair()
  wait(ARM_MS)
  await user.keyboard('{Enter>}')
  expect(box()).toHaveFocus()
  for (let i = 0; i < 40; i++) {
    expect(fireEvent.keyDown(box(), { key: 'Enter', code: 'Enter', repeat: true })).toBe(false) // default prevented
    wait(50)
  }
  await user.keyboard('{/Enter}')
  expect(onKey).not.toHaveBeenCalled()
  await user.keyboard('{Enter}')
  expect(onKey.mock.calls).toEqual([['Enter']])
})

it('right after an Enter in the dialog another one does nothing, and other keys do; after a click Enter works', async () => {
  const onEnter = vi.fn()
  render(
    <>
      <textarea aria-label="Message" onKeyDown={(e) => e.key === 'Enter' && onEnter()} />
      <PairRequestHost />
    </>
  )
  box().focus()
  pair()
  wait(ARM_MS)
  await user.keyboard('{Enter}{Enter}hi you')
  expect(box()).toHaveValue('hi you')
  expect(onEnter).not.toHaveBeenCalled()
  wait(AFTER_MS)

  pair('2')
  wait(ARM_MS)
  await user.click(button('Deny'))
  await user.keyboard('{Enter}')
  expect(onEnter).toHaveBeenCalledOnce()
})

it('never goes back to a button outside a dialog', async () => {
  const send = vi.fn()
  render(
    <>
      <textarea aria-label="Message" />
      <button type="button" onClick={send}>
        Send
      </button>
      <PairRequestHost />
    </>
  )
  button('Send').focus()
  pair()
  act(() => ended('1'))
  expect(box()).toHaveFocus()
})

it('hold to talk: letting go under the dialog ends the recording, and answers nothing', async () => {
  const stopped = vi.fn()
  class FakeRecorder {
    state = 'inactive'
    mimeType = 'audio/webm'
    ondataavailable: ((e: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start(): void {
      this.state = 'recording'
    }
    stop(): void {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob(['x']) })
      this.onstop?.()
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopped }] }) }, configurable: true })
  const onTranscript = vi.fn()
  render(
    <>
      <div>
        <textarea aria-label="Message" />
        <VoiceButton onTranscript={onTranscript} />
      </div>
      <PairRequestHost />
    </>
  )
  box().focus()
  const space = { key: ' ', code: 'Space', ctrlKey: true }
  fireEvent.keyDown(box(), space)
  await waitFor(() => expect(button('Stop voice input')).toBeInTheDocument())
  pair()
  wait(ARM_MS)
  fireEvent.keyDown(button('Deny'), { ...space, repeat: true })
  fireEvent.keyUp(button('Deny'), space)
  await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('hello world'))
  expect(stopped).toHaveBeenCalled()
  expect(screen.getByRole('alertdialog')).toBeInTheDocument()
})
