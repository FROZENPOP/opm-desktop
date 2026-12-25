// @vitest-environment jsdom
// What a pairing request leaves behind: where the focus goes, and what the keys and clicks meant for it can't do.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RemotePairRequest } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { QuitDialog } from '../chat/quit-dialog'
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
    press(button('Allow once'))
    letGo(button('Allow once'))
    expect(respond).toHaveBeenCalledOnce()
  })

  /** A whole click by hand, as the browser sends it. */
  const press = (el: Element): boolean => fireEvent.pointerDown(el) && fireEvent.mouseDown(el, { detail: 1 })
  const letGo = (el: Element): void => {
    fireEvent.pointerUp(el)
    fireEvent.mouseUp(el, { detail: 1 })
    fireEvent.click(el, { detail: 1 })
  }

  it.each([0, 10, 100, 300, AFTER_MS - 1])('the request ends by itself: a click %i ms later approves nothing, a later one does', (ms) => {
    act(() => ended('1'))
    wait(ms)
    const allow = button('Allow for session')
    expect(press(allow)).toBe(false)
    wait(AFTER_MS) // however long the button is held
    letGo(allow)
    expect(respond).not.toHaveBeenCalled()
    press(allow)
    letGo(allow)
    expect(respond).toHaveBeenCalledOnce()
  })

  it('a press that began on the dialog approves nothing when it lets go over the card, however late', () => {
    fireEvent.pointerDown(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Allow' }))
    act(() => ended('1'))
    wait(AFTER_MS * 3)
    letGo(button('Allow once'))
    expect(respond).not.toHaveBeenCalled()
  })

  it.each([
    ['on the dialog', () => fireEvent.pointerDown(screen.getByRole('alertdialog'), { button: 2 }), () => {}],
    ['just after it', () => {}, () => fireEvent.pointerDown(button('Allow once'), { button: 2 })]
  ])('a right click %s takes nothing from the keyboard later: no click follows it', async (_where, before, after) => {
    before()
    act(() => ended('1'))
    after()
    wait(2000)
    button('Deny').focus()
    await user.keyboard('{Enter}')
    expect(respond).toHaveBeenCalledExactlyOnceWith('a', { id: 'x', value: 'Deny' })
  })

  it('the guard and the focus are there the moment the dialog is gone, before any effect could run', () => {
    ended('1') // no act: nothing else is flushed
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(card()).toHaveFocus()
    fireEvent.click(button('Allow once'), { detail: 1 })
    expect(respond).not.toHaveBeenCalled()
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

it('the request ends by itself: Enter does not send the draft just then, and other typing arrives whole', async () => {
  const onEnter = vi.fn()
  render(
    <>
      <textarea aria-label="Message" onKeyDown={(e) => e.key === 'Enter' && onEnter()} />
      <PairRequestHost />
    </>
  )
  await user.type(box(), 'half')
  pair()
  act(() => ended('1'))
  await user.keyboard('{Enter} a draft{Enter}')
  expect(box()).toHaveValue('half a draft')
  expect(onEnter).not.toHaveBeenCalled()
  wait(AFTER_MS)
  await user.keyboard('{Enter}')
  expect(onEnter).toHaveBeenCalledOnce()
})

it('over the quit question: Space on Deny and Space again does not quit', async () => {
  const quit = vi.fn()
  render(
    <>
      <textarea aria-label="Message" />
      <QuitDialog running={1} onQuit={quit} onClose={() => {}} />
      <PairRequestHost />
    </>
  )
  button('Quit').focus()
  pair()
  wait(ARM_MS)
  await user.keyboard(' ')
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
  expect(screen.getByRole('alertdialog')).toHaveFocus()
  await user.keyboard(' ')
  wait(AFTER_MS)
  await user.keyboard(' {Enter}')
  expect(quit).not.toHaveBeenCalled()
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
