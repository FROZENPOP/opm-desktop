// The two window.pi calls voice makes, in one place so tests can mock them.
type VoiceStatus = { ready: true } | { ready: false; reason: string }
type VoiceApi = {
  voiceStatus(): Promise<VoiceStatus>
  transcribe(wav: ArrayBuffer): Promise<{ text: string } | { error: string }>
}

// ponytail: cast until skeleton-v2 adds these to PiApi; then call window.pi directly.
const pi = (): VoiceApi => window.pi as unknown as VoiceApi

// async so a missing bridge method becomes a rejection the caller handles, never a synchronous throw.
export const voiceStatus = async (): Promise<VoiceStatus> => pi().voiceStatus()
export const transcribe = async (wav: ArrayBuffer): Promise<{ text: string } | { error: string }> => pi().transcribe(wav)
