import { execFile } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { availableParallelism, homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export const MAX_WAV_BYTES = 10 * 1024 * 1024
const TIMEOUT_MS = 60_000

function paths(): { bin: string; model: string } {
  const dir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'opm-desktop', 'whisper')
  return {
    bin: process.env.OPM_WHISPER_BIN || join(dir, 'whisper-cli.exe'),
    model: process.env.OPM_WHISPER_MODEL || join(dir, 'models', 'ggml-base.en.bin')
  }
}

const exists = (p: string): Promise<boolean> => access(p).then(
  () => true,
  () => false
)

export async function voiceStatus(): Promise<{ ready: true } | { ready: false; reason: string }> {
  const { bin, model } = paths()
  if (!(await exists(bin))) return { ready: false, reason: `whisper.cpp is not installed: put whisper-cli.exe at ${bin}` }
  if (!(await exists(model))) return { ready: false, reason: `The whisper model is missing: put ggml-base.en.bin at ${model}` }
  return { ready: true }
}

const tail = (s: string): string => s.trim().slice(-500)

/** 16 kHz mono PCM16 WAV in, text out. The command line is the binary plus constant flags and our own temp path. */
export async function transcribe(wav: ArrayBuffer): Promise<{ text: string } | { error: string }> {
  if (!(wav instanceof ArrayBuffer) || wav.byteLength < 44) return { error: 'The recording is not a WAV file.' }
  if (wav.byteLength > MAX_WAV_BYTES) return { error: 'The recording is too long to transcribe (over 10 MB).' }
  const status = await voiceStatus()
  if (!status.ready) return { error: status.reason }
  const { bin, model } = paths()
  const dir = await mkdtemp(join(tmpdir(), 'opm-voice-'))
  const file = join(dir, 'recording.wav')
  try {
    await writeFile(file, Buffer.from(wav))
    const threads = String(Math.max(1, Math.min(8, availableParallelism() - 1)))
    const args = ['-m', model, '-f', file, '-t', threads, '-l', 'en', '-nt', '-np']
    return await new Promise((resolve) => {
      execFile(
        bin,
        args,
        { shell: false, timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (!err) return resolve({ text: String(stdout).trim() })
          const why = err.killed ? 'Transcription timed out after 60 s.' : `whisper-cli failed (exit ${err.code ?? 'unknown'}).`
          const detail = tail(String(stderr))
          resolve({ error: detail ? `${why}\n${detail}` : why })
        }
      )
    })
  } catch (e) {
    return { error: `Couldn't run whisper-cli: ${e instanceof Error ? e.message : String(e)}` }
  } finally {
    // A cleanup failure (EBUSY on Windows) must not turn a result into a rejection.
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
