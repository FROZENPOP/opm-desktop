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
})
