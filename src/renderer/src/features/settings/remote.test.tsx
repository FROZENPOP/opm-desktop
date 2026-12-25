// @vitest-environment jsdom
// Settings > Remote control, against main's calls as src/shared/ipc.ts describes them.
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RemoteHostState, RemoteInfo, RemotePhoneInfo } from '../../../../shared/ipc'
import { ago } from './ago'
import { RENEW_MS, SETTLE_MS } from './pairing-code'
import { SettingsDialog } from './settings-dialog'

const LIFE = 120_000
let info: RemoteInfo
let listeners: Set<(i: RemoteInfo) => void>
let asks: Set<(r: { id: string; phone: string }) => void>
let ends: Set<(id: string) => void>
let codes: number
let pi: { [K in 'setRemote' | 'remotePairingCode' | 'removeRemotePhone' | 'copyText']: ReturnType<typeof vi.fn<NonNullable<PiApi[K]>>> }
let onClose: ReturnType<typeof vi.fn<() => void>>

const on: RemoteHostState = { status: 'on', host: '100.101.1.2', port: 47615 }
const phone = (id: string, name: string, more: Partial<RemotePhoneInfo> = {}): RemotePhoneInfo => ({ id, name, pairedAt: Date.now(), connected: false, ...more })
const listen = <T,>(set: Set<T>) => (cb: T) => (set.add(cb), () => void set.delete(cb))

beforeEach(() => {
  vi.useFakeTimers()
  info = { state: { status: 'off' }, phones: [], computerName: 'Studio Mac' }
  listeners = new Set()
  asks = new Set()
  ends = new Set()
  codes = 0
  onClose = vi.fn()
  pi = {
    setRemote: vi.fn(async (want: boolean) => (info = { ...info, state: want ? on : { status: 'off' } })),
    remotePairingCode: vi.fn(async () => ({ qr: `{"code":"c${++codes}"}`, expiresAt: Date.now() + LIFE })),
    removeRemotePhone: vi.fn(async (id: string) => push({ phones: info.phones.filter((p) => p.id !== id) })),
    copyText: vi.fn(async () => {})
  }
  vi.stubGlobal('pi', {
    ...pi,
    getRemote: async () => info,
    onRemote: listen(listeners),
    onRemotePairRequest: listen(asks),
    onRemotePairEnded: listen(ends)
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function push(change: Partial<RemoteInfo>): void {
  info = { ...info, ...change }
  for (const l of [...listeners]) l(info)
}
const wait = (ms: number): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
async function open(change: Partial<RemoteInfo> = {}): Promise<() => void> {
  info = { ...info, ...change }
  const { unmount } = render(<SettingsDialog onClose={onClose} />)
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Remote control' })))
  await wait(0)
  return unmount
}
const click = (name: string | RegExp, role = 'button'): Promise<void> => act(async () => void fireEvent.click(screen.getByRole(role, { name })))
const code = (): HTMLElement | null => screen.queryByRole('img', { name: 'Pairing code' })
const theSwitch = (): HTMLElement => screen.getByRole('switch', { name: 'Remote control' })

describe('the sections', () => {
  it('arrow keys, Home and End move between General and Remote control; only the open one is a Tab stop', async () => {
    render(<SettingsDialog onClose={onClose} />)
    const tab = (name: string): HTMLElement => screen.getByRole('tab', { name })
    tab('General').focus()
    for (const [key, to, from] of [
      ['ArrowDown', 'Remote control', 'General'],
      ['ArrowRight', 'General', 'Remote control'],
      ['End', 'Remote control', 'General'],
      ['Home', 'General', 'Remote control']
    ]) {
      await act(async () => void fireEvent.keyDown(document.activeElement!, { key }))
      expect(tab(to)).toHaveFocus()
      expect(tab(to)).toHaveAttribute('aria-selected', 'true')
      expect([tab(to).tabIndex, tab(from).tabIndex]).toEqual([0, -1])
      expect(screen.getByRole('region', { name: to })).toBeInTheDocument()
      expect(screen.queryByRole('region', { name: from })).toBeNull()
    }
  })
})

describe('the switch and the states', () => {
  it('off: says what a paired phone can do and that a closed lid stops it; no code is made', async () => {
    await open()
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText(/can do what you can do here, including approving commands/)).toHaveTextContent("closing a laptop's lid still puts it to sleep")
    expect(pi.remotePairingCode).not.toHaveBeenCalled()
  })

  it('turns on and off, and shows a code only while on', async () => {
    await open()
    await click('Remote control', 'switch')
    expect(pi.setRemote).toHaveBeenLastCalledWith(true)
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true')
    expect(code()).toBeInTheDocument()
    await click('Remote control', 'switch')
    expect(pi.setRemote).toHaveBeenLastCalledWith(false)
    expect(code()).toBeNull()
  })

  it.each<[RemoteHostState, RegExp[]]>([
    [{ status: 'no-tailscale' }, [/Tailscale isn't connected/, /on this computer and on your iPhone/, /Sign in to the same account on both/]],
    [{ status: 'port-in-use', port: 47615 }, [/port 47615/, /Quit that program/, /tries again every 10 seconds/]],
    [{ status: 'failed', host: '100.101.1.2', port: 47615, reason: 'permission denied (EACCES)' }, [/100\.101\.1\.2, port 47615: permission denied \(EACCES\)/, /reconnect Tailscale/]]
  ])('$status: says what is wrong and what to do, with the switch on and no code', async (state, texts) => {
    await open({ state })
    expect(theSwitch()).toHaveAttribute('aria-checked', 'true')
    for (const t of texts) expect(screen.getByRole('status')).toHaveTextContent(t)
    expect(code()).toBeNull()
    await act(async () => push({ state: on })) // it came right by itself
    expect(code()).toBeInTheDocument()
  })

  it('a change that failed, an unreadable state, and a build without it say so', async () => {
    pi.setRemote.mockRejectedValueOnce(new Error('no main'))
    const close = await open()
    await click('Remote control', 'switch')
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't turn remote control on: no main")
    expect(theSwitch()).toHaveAttribute('aria-checked', 'false')
    close()
    vi.stubGlobal('pi', { ...pi, getRemote: () => Promise.reject(new Error('gone')) })
    const close2 = await open()
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't read remote control's state: gone")
    close2()
    vi.stubGlobal('pi', {})
    await open()
    expect(screen.getByText("Remote control isn't available in this build.")).toBeInTheDocument()
    expect(theSwitch()).toBeDisabled()
  })

  it('shows `unsaved` while it is set', async () => {
    await open({ unsaved: 'no space left on device (ENOSPC)' })
    expect(screen.getByRole('alert')).toHaveTextContent("isn't saved yet: no space left on device (ENOSPC)")
    act(() => push({ unsaved: undefined }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the pairing code', () => {
  const drawn = (): string => code()!.querySelector('path')!.getAttribute('d')!

  it('counts down and is replaced before it runs out', async () => {
    await open({ state: on })
    expect(screen.getByText(/expires in 2:00/)).toBeInTheDocument()
    const first = drawn()
    await wait(18_000)
    expect(screen.getByText(/expires in 1:42/)).toBeInTheDocument()
    await wait(LIFE - RENEW_MS - 18_000 - 1000)
    expect(drawn()).toBe(first)
    await wait(1000)
    expect(codes).toBe(2)
    expect(drawn()).not.toBe(first)
    expect(screen.getByText(/expires in 2:00/)).toBeInTheDocument()
  })

  it('New code replaces it; Copy code copies the text that is drawn', async () => {
    await open({ state: on })
    await click('New code')
    await click('Copy code')
    expect(pi.copyText).toHaveBeenCalledWith('{"code":"c2"}')
    expect(screen.getByText(/^Copied/)).toBeInTheDocument()
    await click('New code')
    expect(screen.queryByText(/^Copied/)).toBeNull() // that was the old one
    pi.copyText.mockRejectedValueOnce(new Error('denied'))
    await click('Copy code')
    expect(screen.getByText("Couldn't copy: denied")).toBeInTheDocument()
  })

  it('goes while a phone asks and when it pairs; Pair another phone makes a new one', async () => {
    await open({ state: on })
    screen.getByRole('button', { name: 'Copy code' }).focus()
    act(() => asks.forEach((cb) => cb({ id: 'p-1', phone: 'Sam' })))
    expect(code()).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toContainElement(document.activeElement as HTMLElement)
    act(() => ends.forEach((cb) => cb('p-1')))
    await wait(SETTLE_MS - 100)
    act(() => push({ phones: [phone('1', 'Sam')] }))
    await wait(LIFE)
    expect(code()).toBeNull()
    expect(codes).toBe(1)
    expect(screen.getByRole('status')).toHaveTextContent('Sam is paired')
    act(() => push({ phones: [phone('1', 'Sam', { connected: true })] })) // no new phone
    await click('Pair another phone')
    expect(code()).toBeInTheDocument()
  })

  it('a denied or lost request makes a new code: the old one is used up', async () => {
    await open({ state: on })
    act(() => asks.forEach((cb) => cb({ id: 'p-1', phone: 'Sam' })))
    act(() => ends.forEach((cb) => cb('p-1')))
    await wait(SETTLE_MS)
    expect(codes).toBe(2)
    expect(code()).toBeInTheDocument()
  })

  it('goes with the section and with Settings, and nothing makes another then', async () => {
    const close = await open({ state: on })
    await click('General', 'tab')
    expect(code()).toBeNull()
    await wait(LIFE * 2)
    expect(codes).toBe(1)
    await click('Remote control', 'tab')
    expect(codes).toBe(2)
    close()
    await wait(LIFE * 2)
    expect(codes).toBe(2)
    expect([listeners.size, asks.size, ends.size]).toEqual([0, 0, 0])
  })

  it('a refusal says why; Try again asks again', async () => {
    pi.remotePairingCode.mockRejectedValueOnce(new Error("Remote control isn't listening, so a phone can't pair now."))
    await open({ state: on })
    expect(screen.getByRole('alert')).toHaveTextContent("isn't listening")
    await click('Try again')
    expect(code()).toBeInTheDocument()
  })
})

describe('the paired phones', () => {
  const DAY = 86_400_000
  it('show their name and when they last connected, also while remote control is off', async () => {
    await open({ phones: [phone('1', "Sam's iPhone", { connected: true }), phone('2', 'Old iPhone', { lastConnected: Date.now() - 22 * DAY }), phone('3', 'New')] })
    expect(screen.getAllByRole('listitem').map((l) => l.textContent)).toEqual([
      "Sam's iPhoneConnected nowRemove",
      'Old iPhoneLast connected 3 weeks agoRemove',
      'NewPaired just now, not connected yetRemove'
    ])
  })

  it('Remove asks first: Cancel has the focus, Esc closes only the question', async () => {
    await open({ phones: [phone('1', 'Sam'), phone('2', 'Kim')] })
    await click('Remove Sam')
    const question = screen.getByRole('alertdialog', { name: 'Remove Sam?' })
    expect(within(question).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    act(() => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove Sam' })).toHaveFocus()
    expect(pi.removeRemotePhone).not.toHaveBeenCalled()

    await click('Remove Sam')
    await act(async () => void fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' })))
    expect(pi.removeRemotePhone).toHaveBeenCalledWith('1')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'Paired phones' })).toHaveFocus()
  })

  it('a removal that failed says so', async () => {
    pi.removeRemotePhone.mockRejectedValueOnce(new Error('no main'))
    await open({ phones: [phone('1', 'Sam')] })
    await click('Remove Sam')
    await click('Remove')
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't remove Sam: no main")
  })

  it('ago', () => {
    const at = (s: number): string => ago(0, s * 1000)
    expect([59, 60, 7200, 86400, 40 * 86400, 800 * 86400].map(at)).toEqual(['just now', '1 minute ago', '2 hours ago', '1 day ago', '1 month ago', '2 years ago'])
  })
})
