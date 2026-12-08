// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceButton } from '.'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The real api.ts against a bridge that lacks the voice methods: no synchronous throw, the reason shows.
it('a missing window.pi.voiceStatus shows as not ready instead of crashing the tree', async () => {
  vi.stubGlobal('pi', {})
  render(<VoiceButton onTranscript={vi.fn()} />)
  const mic = screen.getByRole('button', { name: 'Start voice input' })
  await waitFor(() => expect(mic).toHaveAttribute('data-unavailable'))
  fireEvent.click(mic)
  expect(await screen.findByRole('alert')).toHaveTextContent(/voiceStatus is not a function/)
})
