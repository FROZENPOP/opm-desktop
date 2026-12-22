import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Mic, Square, X } from 'lucide-react'
import { isMac, keyLabel } from '../../platform'
import { transcribe, voiceStatus } from './api'
import { recordingToWav } from './wav'
import styles from './voice-button.module.css'

const MAX_MS = 2 * 60_000

// Hold to talk: Ctrl+Space, or Option+Space on macOS, where Ctrl+Space switches input sources and Cmd+Space is Spotlight.
const TALK_KEYS = isMac ? 'Alt+Space' : 'Ctrl+Space'
const TALK_MODIFIER = isMac ? 'Alt' : 'Control'
const isTalkKey = (e: KeyboardEvent): boolean =>
  e.code === 'Space' && (isMac ? e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing : e.ctrlKey)

type Status = { ready: true } | { ready: false; reason: string }
type Take = { recorder?: MediaRecorder; stream?: MediaStream; started: number; cancelled: boolean }

function micError(e: unknown): string {
  const name = e instanceof Error ? e.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return isMac
      ? 'Microphone access was denied. Allow it in System Settings > Privacy & Security > Microphone.'
      : 'Microphone access was denied. Allow it in Windows Settings > Privacy & security > Microphone.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || !navigator.mediaDevices)
    return 'No microphone was found. Connect one and try again.'
  if (name === 'NotReadableError') return 'The microphone is in use by another app or could not be opened.'
  return `Couldn't start the microphone: ${e instanceof Error ? e.message : String(e)}`
}

/** Stop a take: transcribe it, or drop it when cancelled (or when the microphone hasn't opened yet). */
function stopTake(t: Take | undefined, cancel = false): void {
  if (!t) return
  if (!t.recorder) t.cancelled = true
  else if (t.recorder.state !== 'inactive') {
    t.cancelled = cancel
    t.recorder.stop()
  }
}

const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Mic button for the composer. Click to start, click again to stop; or hold Ctrl+Space (Option+Space on macOS)
 * while the composer's text box has focus. Esc cancels. The recording is transcribed locally and handed to onTranscript.
 */
export function VoiceButton({ onTranscript, disabled }: { onTranscript: (text: string) => void; disabled?: boolean }): React.JSX.Element {
  const [status, setStatus] = useState<Status>()
  const [phase, setPhase] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [message, setMessage] = useState<string>()
  const take = useRef<Take | undefined>(undefined)
  const holding = useRef(false)
  const spaceHeld = useRef(false) // the Space key is still down from a hold to talk
  const root = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let live = true
    voiceStatus().then(
      (s) => live && setStatus(s),
      (e: unknown) => live && setStatus({ ready: false, reason: `Couldn't check voice input: ${String(e)}` })
    )
    return () => {
      live = false
    }
  }, [])

  const finish = async (blob: Blob): Promise<void> => {
    setPhase('transcribing')
    try {
      const r = await transcribe(await recordingToWav(blob))
      if ('error' in r) setMessage(r.error)
      else if (r.text) onTranscript(r.text)
      else setMessage('No speech was detected.')
    } catch (e) {
      setMessage(`Couldn't transcribe the recording: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setPhase('idle')
    }
  }

  const start = async (): Promise<void> => {
    if (take.current || phase !== 'idle' || disabled) return
    const t: Take = { started: Date.now(), cancelled: false }
    take.current = t
    setMessage(undefined)
    // A take dropped while it was starting is no longer the current one, and must not touch a newer one.
    const fail = (text: string): void => {
      if (take.current && take.current !== t) return
      take.current = undefined
      setMessage(text)
    }
    try {
      const s = await voiceStatus() // re-checked each time: whisper may have been installed since
      setStatus(s)
      if (!s.ready) throw new Error(s.reason)
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e))
    }
    try {
      t.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (e) {
      return fail(micError(e))
    }
    const stream = t.stream
    // Stopped or cancelled before the microphone opened: too short to be worth transcribing.
    if (t.cancelled) return stream.getTracks().forEach((tr) => tr.stop())
    try {
      const recorder = new MediaRecorder(stream)
      const chunks: Blob[] = []
      recorder.ondataavailable = (e) => chunks.push(e.data)
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop())
        take.current = undefined
        if (t.cancelled) setPhase('idle')
        else void finish(new Blob(chunks, { type: recorder.mimeType }))
      }
      t.recorder = recorder
      t.started = Date.now()
      recorder.start()
    } catch (e) {
      stream.getTracks().forEach((tr) => tr.stop())
      return fail(micError(e))
    }
    setElapsed(0)
    setPhase('recording')
  }

  const stop = (): void => {
    const t = take.current
    stopTake(t)
    if (!t || t.recorder) return
    // Let go before the microphone opened (macOS may still be asking for permission): start() closes it when it
    // opens. Forget the take now, so the next click or hold starts a new one.
    take.current = undefined
    setMessage("The microphone wasn't ready yet. Try again.")
  }

  // Elapsed time and the 2-minute cap.
  useEffect(() => {
    if (phase !== 'recording') return
    const id = setInterval(() => {
      const ms = Date.now() - (take.current?.started ?? Date.now())
      setElapsed(ms)
      if (ms >= MAX_MS) stopTake(take.current)
    }, 250)
    return () => clearInterval(id)
  }, [phase])

  // Esc cancels. Capture phase + preventDefault so the composer's Esc-to-abort leaves a run alone.
  useEffect(() => {
    if (phase !== 'recording') return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      holding.current = false
      stopTake(take.current, true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [phase])

  // Hold the talk keys while the composer's text box (the nearest textarea around this button) has focus.
  const composerFocused = (): boolean => {
    const active = document.activeElement
    let el = root.current?.parentElement
    while (el && !el.querySelector('textarea')) el = el.parentElement
    return active instanceof HTMLTextAreaElement && !!el?.contains(active)
  }
  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (e.code !== 'Space') return
    const talk = isTalkKey(e) && composerFocused()
    if (!e.repeat) spaceHeld.current = talk
    // macOS: with Option let go first, the Space still held down would go on to type spaces.
    if (!talk && !(isMac && e.repeat && spaceHeld.current)) return
    e.preventDefault() // on macOS, Option+Space would type a non-breaking space
    if (e.repeat || holding.current || take.current) return
    holding.current = true
    void start()
  })
  const onKeyUp = useEffectEvent((e: KeyboardEvent) => {
    if (!holding.current || (e.code !== 'Space' && e.key !== TALK_MODIFIER)) return
    holding.current = false
    stop()
  })
  // The keyup goes to another window once this one loses focus, so that counts as letting go.
  const onBlur = useEffectEvent(() => {
    spaceHeld.current = false
    if (!holding.current) return
    holding.current = false
    stop()
  })
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // Unmount: drop any recording without transcribing.
  useEffect(
    () => () => {
      const t = take.current
      if (!t) return
      t.cancelled = true
      if (t.recorder?.state === 'recording') t.recorder.stop()
      t.stream?.getTracks().forEach((tr) => tr.stop())
    },
    []
  )

  const recording = phase === 'recording'
  return (
    <span className={styles.wrap} ref={root}>
      <button
        type="button"
        className={styles.mic}
        data-recording={recording || undefined}
        data-unavailable={status && !status.ready ? true : undefined}
        aria-label={recording ? 'Stop voice input' : 'Start voice input'}
        aria-pressed={recording}
        title={recording ? 'Stop (Esc cancels)' : keyLabel(`Voice input (or hold ${TALK_KEYS})`)}
        disabled={disabled || phase === 'transcribing'}
        onClick={() => (recording ? stop() : void start())}
      >
        {recording ? <Square size={12} aria-hidden fill="currentColor" /> : <Mic size={14} aria-hidden />}
      </button>
      {recording && (
        <span className={styles.timer} aria-label={`Recording, ${clock(elapsed)}`}>
          <span className={styles.dot} aria-hidden />
          {clock(elapsed)}
        </span>
      )}
      {phase === 'transcribing' && (
        <span className={styles.timer} role="status">
          Transcribing…
        </span>
      )}
      {message && (
        <span className={styles.popover} role="alert">
          <span>{message}</span>
          <button type="button" className={styles.close} aria-label="Dismiss" onClick={() => setMessage(undefined)}>
            <X size={12} aria-hidden />
          </button>
        </span>
      )}
    </span>
  )
}
