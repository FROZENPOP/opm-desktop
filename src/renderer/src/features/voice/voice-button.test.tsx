// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transcribe, voiceStatus } from './api'
import { VoiceButton } from '.'

vi.mock('./api', () => ({ voiceStatus: vi.fn(), transcribe: vi.fn() }))
vi.mock('./wav', () => ({ recordingToWav: vi.fn(async () => new ArrayBuffer(44)) }))

class FakeRecorder {
  static last: FakeRecorder | undefined
  state: 'inactive' | 'recording' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() {
    FakeRecorder.last = this
  }
  start(): void {
    this.state = 'recording'
  }
  stop(): void {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['x']) })
    this.onstop?.()
  }
}

const trackStop = vi.fn()
const getUserMedia = vi.fn()

beforeEach(() => {
  vi.mocked(voiceStatus).mockResolvedValue({ ready: true })
  vi.mocked(transcribe).mockResolvedValue({ text: 'hello world' })
  getUserMedia.mockResolvedValue({ getTracks: () => [{ stop: trackStop }] })
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  FakeRecorder.last = undefined
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const mic = (): HTMLElement => screen.getByRole('button', { name: /voice input/ })

describe('VoiceButton', () => {
  it('click starts, click stops, and the transcript is handed over', async () => {
    const onTranscript = vi.fn()
    render(<VoiceButton onTranscript={onTranscript} />)
    expect(mic()).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(mic())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop voice input' })).toHaveAttribute('aria-pressed', 'true'))
    expect(screen.getByLabelText(/^Recording, 0:00/)).toBeInTheDocument()
    fireEvent.click(mic())
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('hello world'))
    expect(transcribe).toHaveBeenCalledOnce()
    expect(trackStop).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Start voice input' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('shows "Transcribing…" while waiting for whisper', async () => {
    let done: (v: { text: string }) => void = () => {}
    vi.mocked(transcribe).mockReturnValue(new Promise((r) => (done = r)))
    render(<VoiceButton onTranscript={vi.fn()} />)
    fireEvent.click(mic())
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(mic())
    expect(await screen.findByRole('status')).toHaveTextContent('Transcribing…')
    await act(async () => done({ text: 'x' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('Esc cancels without transcribing, and does not reach other Esc handlers', async () => {
    const onTranscript = vi.fn()
    const other = vi.fn((e: KeyboardEvent) => e.defaultPrevented)
    window.addEventListener('keydown', other)
    render(<VoiceButton onTranscript={onTranscript} />)
    fireEvent.click(mic())
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'false'))
    expect(other).toHaveReturnedWith(true)
    expect(trackStop).toHaveBeenCalled()
    expect(transcribe).not.toHaveBeenCalled()
    expect(onTranscript).not.toHaveBeenCalled()
    window.removeEventListener('keydown', other)
  })

  it('when whisper is not ready, is dimmed and shows the reason instead of recording', async () => {
    vi.mocked(voiceStatus).mockResolvedValue({ ready: false, reason: 'put whisper-cli.exe at C:\\x\\whisper-cli.exe' })
    render(<VoiceButton onTranscript={vi.fn()} />)
    await waitFor(() => expect(mic()).toHaveAttribute('data-unavailable'))
    fireEvent.click(mic())
    expect(await screen.findByRole('alert')).toHaveTextContent('C:\\x\\whisper-cli.exe')
    expect(getUserMedia).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a denied microphone shows a readable message', async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))
    render(<VoiceButton onTranscript={vi.fn()} />)
    fireEvent.click(mic())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Microphone access was denied. Allow it in Windows Settings > Privacy & security > Microphone.'
    )
    expect(mic()).toHaveAttribute('aria-pressed', 'false')
  })

  it('a whisper error is shown, not swallowed', async () => {
    vi.mocked(transcribe).mockResolvedValue({ error: 'whisper-cli failed (exit 3).' })
    const onTranscript = vi.fn()
    render(<VoiceButton onTranscript={onTranscript} />)
    fireEvent.click(mic())
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(mic())
    expect(await screen.findByRole('alert')).toHaveTextContent('exit 3')
    expect(onTranscript).not.toHaveBeenCalled()
  })

  it('holding Ctrl+Space in the composer records while held', async () => {
    const onTranscript = vi.fn()
    render(
      <div>
        <textarea aria-label="Message" />
        <VoiceButton onTranscript={onTranscript} />
      </div>
    )
    // Not in the composer: nothing happens.
    fireEvent.keyDown(document.body, { code: 'Space', key: ' ', ctrlKey: true })
    await act(async () => {})
    expect(getUserMedia).not.toHaveBeenCalled()

    const box = screen.getByRole('textbox', { name: 'Message' })
    box.focus()
    fireEvent.keyDown(box, { code: 'Space', key: ' ', ctrlKey: true })
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.keyDown(box, { code: 'Space', key: ' ', ctrlKey: true, repeat: true })
    expect(FakeRecorder.last?.state).toBe('recording')
    fireEvent.keyUp(box, { code: 'Space', key: ' ', ctrlKey: true })
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('hello world'))
    expect(getUserMedia).toHaveBeenCalledOnce()
    // Releasing Ctrl stops it too, and Option+Space (the Mac keys) is nothing here.
    fireEvent.keyDown(box, { code: 'Space', key: ' ', ctrlKey: true })
    await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.keyUp(box, { code: 'ControlLeft', key: 'Control' })
    expect(FakeRecorder.last?.state).toBe('inactive')
    await waitFor(() => expect(mic()).toHaveAttribute('title', 'Voice input (or hold Ctrl+Space)'))
    expect(fireEvent.keyDown(box, { code: 'Space', key: ' ', altKey: true })).toBe(true)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  // The microphone button must never go dead: whatever ends a take, the next click or hold records.
  describe('after a take that failed or was dropped', () => {
    const NOT_READY = "The microphone wasn't ready yet. Try again."
    const TALK = { code: 'Space', key: ' ', ctrlKey: true }
    const onTranscript = vi.fn()
    let box: HTMLElement
    beforeEach(() => {
      render(
        <div>
          <textarea aria-label="Message" />
          <VoiceButton onTranscript={onTranscript} />
        </div>
      )
      box = screen.getByRole('textbox', { name: 'Message' })
      box.focus()
    })

    const press = {
      click: () => fireEvent.click(mic()),
      hold: () => fireEvent.keyDown(box, TALK)
    }
    const release = { click: press.click, hold: () => fireEvent.keyUp(box, TALK) }
    const recording = (): Promise<void> => waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'true'))
    /** One whole take, from start to transcript. */
    const record = async (how: 'click' | 'hold'): Promise<void> => {
      press[how]()
      await recording()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      release[how]()
      await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('hello world'))
    }
    /** The next getUserMedia stays open, as while macOS asks for permission, until the test answers it. */
    const pendingMic = (): { stop: () => void; open: () => Promise<void>; deny: () => Promise<void> } => {
      const request = Promise.withResolvers<unknown>()
      const stop = vi.fn()
      getUserMedia.mockReturnValueOnce(request.promise)
      return {
        stop,
        open: () => act(async () => request.resolve({ getTracks: () => [{ stop }] })),
        deny: () => act(async () => request.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })))
      }
    }
    /** Holds the talk keys and lets go before the microphone has opened. */
    const drop = async (): Promise<void> => {
      press.hold()
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
      release.hold()
    }

    for (const next of ['click', 'hold'] as const) {
      it(`keys released before the microphone opened: says so, and the next ${next} records`, async () => {
        const first = pendingMic()
        await drop()
        await first.open()
        expect(first.stop).toHaveBeenCalledOnce()
        expect(FakeRecorder.last).toBeUndefined()
        await record(next)
        expect(getUserMedia).toHaveBeenCalledTimes(2)
      })

      it(`the next ${next} records even while the first microphone request is still waiting`, async () => {
        const first = pendingMic()
        await drop()
        press[next]()
        await recording()
        await first.open()
        expect(first.stop).toHaveBeenCalledOnce()
        expect(trackStop).not.toHaveBeenCalled()
        expect(mic()).toHaveAttribute('aria-pressed', 'true')
        release[next]()
        await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('hello world'))
      })
    }

    it('a dropped take shows a message, and a refusal that comes later replaces it', async () => {
      const first = pendingMic()
      await drop()
      expect(await screen.findByRole('alert')).toHaveTextContent(NOT_READY)
      await first.deny()
      expect(screen.getByRole('alert')).toHaveTextContent('Microphone access was denied.')
    })

    it('a refusal of a dropped take leaves a newer recording alone', async () => {
      const first = pendingMic()
      await drop()
      press.click()
      await recording()
      await first.deny()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      release.click()
      await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('hello world'))
    })

    it('unmounting before the microphone opened stops its tracks', async () => {
      const first = pendingMic()
      press.click()
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
      cleanup()
      await first.open()
      expect(first.stop).toHaveBeenCalledOnce()
      expect(FakeRecorder.last).toBeUndefined()
    })

    for (const [what, Broken] of [
      [
        'new MediaRecorder()',
        class {
          constructor() {
            throw new Error('no encoder')
          }
        }
      ],
      [
        'recorder.start()',
        class extends FakeRecorder {
          start(): void {
            throw new Error('no encoder')
          }
        }
      ]
    ] as const)
      it(`${what} throws: tracks stopped, a readable message, and the next click records`, async () => {
        vi.stubGlobal('MediaRecorder', Broken)
        press.click()
        expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't start the microphone: no encoder")
        expect(trackStop).toHaveBeenCalledOnce()
        expect(mic()).toHaveAttribute('aria-pressed', 'false')
        vi.stubGlobal('MediaRecorder', FakeRecorder)
        await record('click')
      })

    it('losing the window while the keys are held stops the recording, and the next hold records', async () => {
      press.hold()
      await recording()
      fireEvent.blur(window) // the keyup goes to another window
      expect(FakeRecorder.last?.state).toBe('inactive')
      await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('hello world'))
      onTranscript.mockClear()
      await waitFor(() => expect(mic()).toHaveAttribute('aria-pressed', 'false'))
      await record('hold')
    })

    it('losing the window before the microphone opened drops the take, and the next hold records', async () => {
      const first = pendingMic()
      press.hold()
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce())
      fireEvent.blur(window)
      await first.open()
      expect(FakeRecorder.last).toBeUndefined()
      expect(first.stop).toHaveBeenCalledOnce()
      expect(screen.getByRole('alert')).toHaveTextContent(NOT_READY)
      await record('hold')
    })

    it('a recording started by clicking goes on when the window loses focus', async () => {
      press.click()
      await recording()
      fireEvent.blur(window)
      expect(FakeRecorder.last?.state).toBe('recording')
      release.click()
      await waitFor(() => expect(onTranscript).toHaveBeenCalledExactlyOnceWith('hello world'))
    })
  })
})
