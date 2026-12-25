// @vitest-environment jsdom
// What Remote control says on Windows and on a Mac, whichever this runs on.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteHostState, RemoteInfo } from '../../../../shared/ipc'
import { RemoteControl } from './remote-control'

const system = vi.hoisted(() => ({ mac: false }))
vi.mock('../../platform', async (original) => ({
  ...(await original<typeof import('../../platform')>()),
  get isMac() {
    return system.mac
  }
}))

const FIREWALL =
  "If Windows asks about network access, choose Allow. If your phone can't connect, allow OPM Desktop in Windows Security, under Firewall & network protection."
const on: RemoteHostState = { status: 'on', host: '100.101.1.2', port: 47615 }

async function open(state: RemoteHostState, mac: boolean): Promise<void> {
  system.mac = mac
  let info: RemoteInfo = { state, phones: [], computerName: 'PC' }
  vi.stubGlobal('pi', {
    getRemote: async () => info,
    setRemote: async (want: boolean) => (info = { ...info, state: want ? on : { status: 'off' } }),
    remotePairingCode: async () => ({ qr: '{"code":"c"}', expiresAt: Date.now() + 120_000 })
  })
  await act(async () => void render(<RemoteControl />))
}
const text = (): string => document.body.textContent ?? ''

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('on Windows', () => {
  it('says what to do about the firewall while it listens, also when it was just turned on', async () => {
    await open({ status: 'off' }, false)
    expect(text()).not.toContain('Windows')
    const toggle = screen.getByRole('switch', { name: 'Remote control' })
    await act(async () => void fireEvent.click(toggle))
    expect(screen.getByText(FIREWALL)).toBeInTheDocument()
    await act(async () => void fireEvent.click(toggle))
    expect(text()).not.toContain('Windows')
  })

  it('leaves it out while something else is in the way', async () => {
    await open({ status: 'no-tailscale' }, false)
    expect(text()).not.toContain('Windows')
  })
})

it('on a Mac nothing speaks of Windows, and on neither does anything speak of a Mac', async () => {
  await open(on, true)
  expect(screen.getByRole('img', { name: 'Pairing code' })).toBeInTheDocument()
  expect(text()).not.toMatch(/Windows|Firewall/)
  expect(text()).not.toMatch(/\bMac\b|macOS|⌘/)
  cleanup()
  await open(on, false)
  expect(text()).not.toMatch(/\bMac\b|macOS|⌘/)
})
