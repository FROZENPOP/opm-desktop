// Stub from the architect: the voice task replaces it. Contract in ARCHITECTURE.md ("v2 rules", Voice).
export async function voiceStatus(): Promise<{ ready: true } | { ready: false; reason: string }> {
  return { ready: false, reason: 'Voice input is not built yet.' }
}

export async function transcribe(_wav: ArrayBuffer): Promise<{ text: string } | { error: string }> {
  return { error: 'Voice input is not built yet.' }
}
