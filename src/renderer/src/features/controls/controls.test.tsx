// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RpcCommandInput, RpcResult } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import { Controls } from '.'
import { contextLabel } from './model-info'
import { openModelMenu } from './open-request'

const model = (
  provider: string,
  id: string,
  name: string,
  reasoning = true,
  contextWindow = 131072,
  input = ['text']
): Record<string, unknown> => ({ provider, id, name, reasoning, contextWindow, input })
const MODELS = [
  model('ollama', 'qwen3:32b', 'Qwen 3 32B', true, 65536, ['text', 'image']),
  model('lmstudio', 'llama-3.3', 'Llama 3.3', false),
  model('ollama', 'gpt-oss:20b', 'GPT-OSS 20B', true, 128000),
  model('ollama', 'devstral', 'Devstral', false, 1048576)
]

type Handler = (cmd: RpcCommandInput) => RpcResult<unknown> | undefined
type Mocked = { [K in keyof PiApi]: ReturnType<typeof vi.fn> }
let pi: Mocked
let state: { model: Record<string, unknown>; thinkingLevel: string; isStreaming: boolean }
let override: Handler
let opened = 0

function setup(): void {
  state = { model: MODELS[0], thinkingLevel: 'medium', isStreaming: false }
  override = () => undefined
  pi = {
    open: vi.fn(async () => ({ key: `k${++opened}` })),
    close: vi.fn(async () => {}),
    send: vi.fn(async (_key: string, cmd: RpcCommandInput) => {
      const o = override(cmd)
      if (o) return o
      switch (cmd.type) {
        case 'get_state':
          return { ok: true, data: { ...state, isCompacting: false } }
        case 'get_available_models':
          return { ok: true, data: { models: MODELS } }
        case 'get_available_thinking_levels':
          return { ok: true, data: { levels: state.model.reasoning ? ['off', 'low', 'medium', 'high'] : ['off'] } }
        case 'set_model':
          state.model = MODELS.find((m) => m.provider === cmd.provider && m.id === cmd.modelId) ?? state.model
          return { ok: true, data: state.model }
        case 'set_thinking_level':
          state.thinkingLevel = String(cmd.level)
          return { ok: true, data: undefined }
        default:
          return { ok: true, data: { messages: [] } }
      }
    }),
    onEvent: vi.fn(() => () => {}),
    onExit: vi.fn(() => () => {}),
    listSessions: vi.fn(async () => []),
    renameSession: vi.fn(async () => {}),
    deleteSession: vi.fn(async () => {}),
    moveSession: vi.fn(async () => ({ file: "moved.jsonl" })),
    pickFolder: vi.fn(async () => null),
    readFile: vi.fn(async () => ({ text: '' })),
    readImage: vi.fn(async () => ({ error: 'none' })),
    respondExtensionUi: vi.fn(async () => {}),
    voiceStatus: vi.fn(async () => ({ ready: false as const, reason: '' })),
    transcribe: vi.fn(async () => ({ error: '' })),
    getEnvironment: vi.fn(async () => ({ error: '' }))
  }
  window.pi = pi as unknown as PiApi
}

const sent = (type: string): RpcCommandInput[] =>
  pi.send.mock.calls.map((c) => c[1] as RpcCommandInput).filter((c) => c.type === type)

async function openIn(cwd: string): Promise<void> {
  await act(() => usePiStore.getState().openSession({ cwd }))
}

beforeEach(() => {
  localStorage.clear()
  usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined, launched: false })
  setup()
})
afterEach(cleanup)

describe('folder chip', () => {
  it('opens a session in the chosen folder; cancel does nothing; a rejected dialog shows an error', async () => {
    const user = userEvent.setup()
    render(<Controls />)

    pi.pickFolder.mockResolvedValueOnce(null)
    await user.click(screen.getByRole('button', { name: 'Choose folder' }))
    expect(pi.pickFolder).toHaveBeenCalledTimes(1)
    expect(pi.open).not.toHaveBeenCalled()

    pi.pickFolder.mockRejectedValueOnce(new Error('dialog broke'))
    await user.click(screen.getByRole('button', { name: 'Choose folder' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('dialog broke')

    pi.pickFolder.mockResolvedValueOnce('C:\\work\\proj')
    await user.click(screen.getByRole('button', { name: 'Choose folder' }))
    await waitFor(() => expect(pi.open).toHaveBeenCalledWith({ cwd: 'C:\\work\\proj' }))
    const chip = await screen.findByRole('button', { name: 'Folder: proj' })
    expect(chip).toHaveAttribute('title', 'C:\\work\\proj')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers the last five distinct folders, newest first, after a reload; picking one moves the empty session', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Controls />)
    for (const f of ['/a', '/b', '/c', '/d', '/e', '/f', '/b']) await openIn(f)
    unmount()

    usePiStore.setState({ sessions: {}, activeKey: undefined }) // as after a restart: no session open
    pi.open.mockClear()
    render(<Controls />)
    // Pi starts at once in the newest folder.
    await user.click(await screen.findByRole('button', { name: 'Folder: b' }))
    expect(pi.open).toHaveBeenCalledWith({ cwd: '/b' })
    const options = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['f/f', 'e/e', 'd/d', 'c/c', 'Choose another folder…'])

    const empty = usePiStore.getState().activeKey
    await user.click(options[0])
    await waitFor(() => expect(pi.open).toHaveBeenLastCalledWith({ cwd: '/f' }))
    expect(pi.close).toHaveBeenCalledWith(empty) // the unused Pi closed
    expect(Object.values(usePiStore.getState().sessions).map((x) => x.cwd)).toEqual(['/f'])
    expect(pi.pickFolder).not.toHaveBeenCalled()
  })

  it('shows no recent-folders menu before any folder was used', () => {
    render(<Controls />)
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Recent folders' })).not.toBeInTheDocument()
  })

  it('with an empty session open, the menu offers "Choose another folder…"', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: 'Folder: a' }))
    expect(screen.getByRole('option', { name: 'Choose another folder…' })).toBeInTheDocument()
  })
})

describe('new-session screen', () => {
  it('with a recent folder, Pi starts there at once and the model menu lists models before any message', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a', '/b']))
    render(<Controls />)
    expect(pi.open).toHaveBeenCalledWith({ cwd: '/a' })
    await user.click(await modelButton('Model: Qwen 3 32B · Medium'))
    expect(topRows()).toEqual(['Qwen 3 32B']) // the current model, as most recently used
    expect(sent('prompt')).toHaveLength(0)
    expect(pi.open).toHaveBeenCalledTimes(1)
  })

  it('starts once per app run: closing the last session or remounting starts no other Pi', async () => {
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a']))
    const { unmount } = render(<Controls />)
    await screen.findByRole('button', { name: 'Folder: a' })
    await act(() => usePiStore.getState().closeSession(usePiStore.getState().activeKey ?? ''))
    unmount()
    render(<Controls />) // as when the active session changes: the composer, and Controls with it, remount
    await act(async () => {})
    expect(pi.open).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
  })

  it('a remembered folder that is gone leaves Recent folders: first-run state, with the error', async () => {
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/gone', '/b']))
    pi.open.mockRejectedValueOnce(new Error("Error invoking remote method 'pi:open': Error: Folder does not exist."))
    render(<Controls />)
    await waitFor(() => expect(JSON.parse(localStorage.getItem('opm.recentFolders') ?? '[]')).toEqual(['/b']))
    expect(usePiStore.getState().error).toBe('Folder does not exist.')
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Model:/ })).toBeDisabled()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Recent folders' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['b/b', 'Choose another folder…'])
  })

  it('any other failed start keeps the folder', async () => {
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a']))
    pi.open.mockRejectedValueOnce(new Error('Pi did not answer within 30 s.'))
    render(<Controls />)
    await waitFor(() => expect(usePiStore.getState().error).toBe('Pi did not answer within 30 s.'))
    expect(JSON.parse(localStorage.getItem('opm.recentFolders') ?? '[]')).toEqual(['/a'])
  })

  it('first run, no recent folder: no Pi, "Choose folder", and the model chip disabled', () => {
    render(<Controls />)
    expect(pi.open).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeEnabled()
    const model = screen.getByRole('button', { name: /^Model:/ })
    expect(model).toBeDisabled()
    expect(model).toHaveAttribute('title', 'Choose a folder first')
  })

  it('the folder chip is gone once the session has a message', async () => {
    render(<Controls />)
    await openIn('/a')
    expect(screen.getByRole('button', { name: 'Folder: a' })).toBeInTheDocument()
    const key = usePiStore.getState().activeKey ?? ''
    act(() => usePiStore.getState().applyEvent(key, { type: 'message_start', message: { role: 'user', content: 'hi', timestamp: 1 } }))
    expect(screen.queryByRole('button', { name: 'Folder: a' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Model:/ })).toBeInTheDocument()
  })
})

describe('one Pi per open', () => {
  it('a double click on Choose folder picks and opens once', async () => {
    const user = userEvent.setup()
    let answer: (f: string) => void = () => {}
    pi.pickFolder.mockReturnValueOnce(new Promise((r) => (answer = r)))
    render(<Controls />)
    await user.dblClick(screen.getByRole('button', { name: 'Choose folder' }))
    await act(async () => answer('/a'))
    await screen.findByRole('button', { name: 'Folder: a' })
    expect(pi.pickFolder).toHaveBeenCalledTimes(1)
    expect(pi.open).toHaveBeenCalledTimes(1)
  })

  it('an open folder menu closes when Pi starts, so a recent folder cannot start a second open', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a', '/b']))
    render(<Controls />)
    await user.click(await screen.findByRole('button', { name: 'Folder: a' }))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    act(() => usePiStore.setState({ opening: { cwd: '/elsewhere' } }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(pi.open).toHaveBeenCalledTimes(1) // only the start in /a
  })
})

describe('folder menus by keyboard', () => {
  it('Folder: ArrowDown opens, arrows move, Enter opens that folder, focus lands on the new chip', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a', '/b', '/c']))
    render(<Controls />)
    const chip = await screen.findByRole('button', { name: 'Folder: a' })
    chip.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('listbox')).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}') // b -> c -> other -> c
    await waitFor(() => expect(pi.open).toHaveBeenLastCalledWith({ cwd: '/c' }))
    expect(pi.open).toHaveBeenCalledTimes(2)
    // The chip now names the new folder; focus lands there.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Folder: c' })).toHaveFocus())
  })

  it('Folder (session open): End then Enter picks "Choose another folder…"', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await openIn('/b')
    pi.pickFolder.mockResolvedValueOnce('/c')
    const folder = screen.getByRole('button', { name: 'Folder: b' })
    folder.focus()
    await user.keyboard('{Enter}{End}{Enter}')
    await waitFor(() => expect(pi.open).toHaveBeenLastCalledWith({ cwd: '/c' }))
    expect(pi.pickFolder).toHaveBeenCalledTimes(1)
  })
})

describe('long paths', () => {
  it('keeps the folder name and shortens the path in the middle, with the full path in the tooltip', async () => {
    const user = userEvent.setup()
    const long = 'C:\\Users\\someone\\OneDrive\\course-name\\proj\\project-name\\project-name'
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/x', long]))
    render(<Controls />)
    await user.click(await screen.findByRole('button', { name: 'Folder: x' }))
    const option = screen.getAllByRole('option')[0]
    expect(option).toHaveAttribute('title', long)
    expect(option.firstChild).toHaveTextContent(/^project-name$/)
    expect(option.lastChild?.textContent).toMatch(/^C:\\Users\\som….*project-name$/)
    expect(option.lastChild?.textContent?.length).toBeLessThanOrEqual(36)
  })
})

// ---- Model and effort menu ----

const modelButton = (name: RegExp | string = /^Model:/): Promise<HTMLElement> => screen.findByRole('button', { name })
const nameOf = (row: HTMLElement): string => row.querySelector('[data-name]')?.textContent ?? ''
const topRows = (): string[] =>
  within(screen.getByRole('menu', { name: 'Models' }))
    .getAllByRole('menuitemradio')
    .map(nameOf)
const stored = (key: string): unknown => JSON.parse(localStorage.getItem(key) ?? 'null')

describe('model menu: opened from outside (/model)', () => {
  it('openModelMenu opens it with focus on the current model; not while the chip is disabled', async () => {
    render(<Controls />)
    act(() => openModelMenu()) // no session: the chip is disabled, so nothing opens
    expect(screen.queryByRole('menu', { name: 'Models' })).toBeNull()
    await openIn('/a')
    await modelButton()
    act(() => openModelMenu())
    expect(await screen.findByRole('menu', { name: 'Models' })).toBeInTheDocument()
    await waitFor(() => expect(topRows()).toEqual(['Qwen 3 32B']))
    expect(screen.getByRole('menu', { name: 'Models' }).contains(document.activeElement)).toBe(true)
  })
})

describe('model menu: favorites (1)', () => {
  it('stars go to the top in starring order and persist; unstarring removes; none starred shows three recent', async () => {
    const user = userEvent.setup()
    localStorage.setItem(
      'opm.recentModels',
      JSON.stringify(['ollama/gpt-oss:20b', 'lmstudio/llama-3.3', 'ollama/devstral', 'ollama/qwen3:32b'])
    )
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())

    // None starred: the current model, then the most recent ones, three in all, with hollow stars.
    expect(topRows()).toEqual(['Qwen 3 32B', 'GPT-OSS 20B', 'Llama 3.3'])
    for (const n of ['Qwen 3 32B', 'GPT-OSS 20B', 'Llama 3.3'])
      expect(screen.getByRole('button', { name: `Star ${n}` })).toHaveAttribute('aria-pressed', 'false')

    await user.click(screen.getByRole('button', { name: 'Star Llama 3.3' }))
    expect(topRows()).toEqual(['Llama 3.3'])
    // Starring from More models moves it to the top, after the earlier star.
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(
      within(screen.getByRole('listbox', { name: 'More models' })).getByRole('button', { name: 'Star GPT-OSS 20B' })
    )
    expect(topRows()).toEqual(['Llama 3.3', 'GPT-OSS 20B'])
    expect(screen.getByRole('button', { name: 'Star GPT-OSS 20B' })).toHaveAttribute('aria-pressed', 'true')
    expect(stored('opm.favoriteModels')).toEqual(['lmstudio/llama-3.3', 'ollama/gpt-oss:20b'])

    await user.click(screen.getByRole('button', { name: 'Star Llama 3.3' }))
    expect(topRows()).toEqual(['GPT-OSS 20B'])
    expect(stored('opm.favoriteModels')).toEqual(['ollama/gpt-oss:20b'])

    // Persisted: a fresh mount shows the same favorites.
    cleanup()
    render(<Controls />)
    await user.click(await modelButton())
    expect(topRows()).toEqual(['GPT-OSS 20B'])
  })

  it('picking a model records it as recent', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('option', { name: /Devstral/ }))
    await modelButton('Model: Devstral')
    expect(stored('opm.recentModels')).toEqual(['ollama/devstral'])
  })
})

describe('model menu: descriptions (2)', () => {
  it('shows provider, context window, vision and reasoning; the current model has the check', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.favoriteModels', JSON.stringify(MODELS.map((m) => `${m.provider}/${m.id}`)))
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    const rows = within(screen.getByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Qwen 3 32Bollama · 64K · vision · reasoning',
      'Llama 3.3lmstudio · 128K',
      'GPT-OSS 20Bollama · 128K · reasoning',
      'Devstralollama · 1M'
    ])
    expect(rows.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(rows[0].querySelector('svg')).not.toBeNull() // the check mark
    expect(rows[1].querySelector('svg')).toBeNull()
  })
})

describe('model menu: effort (3)', () => {
  it("lists exactly Pi's levels, sets one, reads '<name> · <effort>', and hides for a model with only off", async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton('Model: Qwen 3 32B · Medium'))
    await user.click(screen.getByRole('menuitem', { name: /Thinking/ }))
    const flyout = screen.getByRole('menu', { name: 'Thinking' })
    expect(within(flyout).getAllByRole('menuitemradio').map((o) => o.textContent)).toEqual([
      'Off',
      'Low',
      'Medium',
      'High'
    ])
    expect(within(flyout).getByRole('menuitemradio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(flyout).getByRole('menuitemradio', { name: 'High' }))
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
    expect(await modelButton('Model: Qwen 3 32B · High')).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    expect(await modelButton('Model: Llama 3.3')).toBeInTheDocument()
    await user.click(await modelButton())
    expect(screen.queryByRole('menuitem', { name: /Thinking/ })).not.toBeInTheDocument()
  })

  it('names xhigh "Extra high"', async () => {
    const user = userEvent.setup()
    state.thinkingLevel = 'xhigh'
    override = (cmd) =>
      cmd.type === 'get_available_thinking_levels' ? { ok: true, data: { levels: ['off', 'high', 'xhigh'] } } : undefined
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton('Model: Qwen 3 32B · Extra high'))
    expect(screen.getByRole('menuitem', { name: 'Thinking: Extra high' })).toBeInTheDocument()
  })

  it('a failed set shows an error', async () => {
    const user = userEvent.setup()
    override = (cmd) => (cmd.type === 'set_thinking_level' ? { ok: false, error: 'nope' } : undefined)
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /Thinking/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Low' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't set thinking to Low: nope")
    expect(localStorage.getItem('opm.thinkingLevels')).toBeNull() // a failed set isn't remembered
  })

  it('a level Pi clamps shows and is remembered as the level Pi reports', async () => {
    const user = userEvent.setup()
    override = (cmd) => {
      if (cmd.type !== 'set_thinking_level') return undefined
      state.thinkingLevel = 'medium' // Pi clamped it, without an event
      return { ok: true, data: undefined }
    }
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /Thinking/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Low' }))
    expect(await modelButton('Model: Qwen 3 32B · Medium')).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem('opm.thinkingLevels') ?? '{}')).toEqual({ 'ollama/qwen3:32b': 'medium' })
  })

  it('a resumed session keeps the level in its file, even with one remembered', async () => {
    localStorage.setItem('opm.thinkingLevels', JSON.stringify({ 'ollama/qwen3:32b': 'high' }))
    render(<Controls />)
    await act(() => usePiStore.getState().openSession({ cwd: '/r', sessionFile: '/r/s.jsonl' }))
    expect(await modelButton('Model: Qwen 3 32B · Medium')).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 50))
    expect(sent('set_thinking_level')).toEqual([])
  })

  it('remembers the level per model: switching back and a new session start at it', async () => {
    const user = userEvent.setup()
    const pick = async (level: string): Promise<void> => {
      await user.click(await modelButton())
      await user.click(screen.getByRole('menuitem', { name: /Thinking/ }))
      await user.click(screen.getByRole('menuitemradio', { name: level }))
    }
    const switchTo = async (name: RegExp): Promise<void> => {
      await user.click(await modelButton())
      await user.click(screen.getByRole('menuitem', { name: /More models/ }))
      await user.click(screen.getByRole('option', { name }))
    }
    render(<Controls />)
    await openIn('/a')
    expect(sent('set_thinking_level')).toEqual([]) // nothing remembered yet: Pi's own level
    await pick('High')
    expect(JSON.parse(localStorage.getItem('opm.thinkingLevels') ?? '{}')).toEqual({ 'ollama/qwen3:32b': 'high' })

    // A model with nothing remembered keeps Pi's level; picking one for it is kept separately.
    await switchTo(/GPT-OSS/)
    expect(sent('set_thinking_level')).toHaveLength(1)
    await pick('Low')
    expect(await modelButton('Model: GPT-OSS 20B · Low')).toBeInTheDocument()

    // Back to Qwen: its own level again.
    await switchTo(/Qwen 3 32B/)
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
    expect(await modelButton('Model: Qwen 3 32B · High')).toBeInTheDocument()

    // A new session starts on the last model at that model's level.
    state.thinkingLevel = 'medium'
    await openIn('/b')
    await waitFor(() => expect(sent('set_thinking_level')).toHaveLength(4))
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
  })
})

describe('model menu: more models (4)', () => {
  it('search filters by name and provider; picking selects and closes', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    const list = screen.getByRole('listbox', { name: 'More models' })
    // Every model not in the top section, grouped by provider.
    expect(within(list).getAllByRole('option').map(nameOf)).toEqual(['Llama 3.3', 'GPT-OSS 20B', 'Devstral'])
    expect(within(list).getByText('lmstudio', { selector: '[role=presentation]' })).toBeInTheDocument()
    const search = screen.getByRole('combobox', { name: 'Search models' })
    expect(search).toHaveFocus()
    await user.type(search, 'lmstudio')
    expect(within(list).getAllByRole('option').map(nameOf)).toEqual(['Llama 3.3'])
    await user.clear(search)
    await user.type(search, 'GPT')
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'GPT-OSS 20Bollama · 128K · reasoning'
    ])
    await user.type(search, 'zzz')
    expect(within(list).getByText('No matches')).toBeInTheDocument()
    await user.clear(search)
    await user.click(screen.getByRole('option', { name: /GPT-OSS/ }))
    expect(sent('set_model').at(-1)).toMatchObject({ provider: 'ollama', modelId: 'gpt-oss:20b' })
    expect(await modelButton('Model: GPT-OSS 20B · Medium')).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('a starred model that is unavailable is hidden but kept in storage', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.favoriteModels', JSON.stringify(['gone/x', 'ollama/devstral']))
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    expect(topRows()).toEqual(['Devstral'])
    expect(screen.queryByText(/gone/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('button', { name: 'Star Llama 3.3' }))
    expect(stored('opm.favoriteModels')).toEqual(['gone/x', 'ollama/devstral', 'lmstudio/llama-3.3'])
  })
})

describe('model menu: keyboard (5)', () => {
  it('arrows, Enter, Right/Left for flyouts, Esc closes and returns focus; stars reachable', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentModels', JSON.stringify(['lmstudio/llama-3.3']))
    render(<Controls />)
    await openIn('/a')
    const button = await modelButton('Model: Qwen 3 32B · Medium')
    button.focus()

    // ArrowDown opens with focus on the current model; Esc closes and returns focus.
    await user.keyboard('{ArrowDown}')
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menuitemradio', { name: /Qwen 3 32B/ })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(button).toHaveFocus()

    // Rows: Qwen, Llama, Thinking, More models. Right on Thinking opens its flyout on the current level.
    await user.keyboard('{Enter}')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: /Thinking/ })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('menuitemradio', { name: 'Medium' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.queryByRole('menu', { name: 'Thinking' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Thinking/ })).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}')
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
    expect(await modelButton('Model: Qwen 3 32B · High')).toHaveFocus()

    // More models: Right opens it with focus in the search box; Left goes back; arrows and Enter pick.
    await user.keyboard('{ArrowDown}{End}')
    expect(screen.getByRole('menuitem', { name: /More models/ })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('combobox', { name: 'Search models' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('menuitem', { name: /More models/ })).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}') // GPT-OSS -> Devstral
    expect(sent('set_model').at(-1)).toMatchObject({ modelId: 'devstral' })
    expect(await modelButton('Model: Devstral')).toHaveFocus()

    // Star buttons: Tab from a row reaches its star; Space presses it.
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitemradio', { name: /Devstral/ })).toHaveFocus()
    await user.tab()
    const star = screen.getByRole('button', { name: 'Star Devstral' })
    expect(star).toHaveFocus()
    expect(star).toHaveAttribute('aria-pressed', 'false')
    await user.keyboard(' ')
    expect(star).toHaveAttribute('aria-pressed', 'true')
    expect(stored('opm.favoriteModels')).toEqual(['ollama/devstral'])
    await user.keyboard('{Escape}')
    expect(await modelButton('Model: Devstral')).toHaveFocus()
  })

  it('Esc is preventDefault-ed so it does not also stop a run', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    const notPrevented = fireEvent.keyDown(screen.getByRole('menuitemradio', { name: /Qwen/ }), { key: 'Escape' })
    expect(notPrevented).toBe(false)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('a click outside closes the menu', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('model menu: state and errors', () => {
  it('while Pi is running only the effort can change; once Pi exits the button is disabled', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentModels', JSON.stringify(['lmstudio/llama-3.3']))
    render(<Controls />)
    await openIn('/a')
    const button = await modelButton()
    const setStatus = (status: 'running' | 'exited'): void =>
      act(() => {
        const key = usePiStore.getState().activeKey as string
        usePiStore.setState((s) => ({ sessions: { ...s.sessions, [key]: { ...s.sessions[key], status } } }))
      })
    setStatus('running')
    expect(button).toBeEnabled()
    await user.click(button)

    const llama = screen.getByRole('menuitemradio', { name: /Llama 3.3/ })
    expect(llama).toHaveAttribute('aria-disabled', 'true')
    expect(llama).toHaveAttribute('title', "Can't change the model while Pi is working")
    await user.click(llama)
    expect(sent('set_model')).toHaveLength(0)
    const more = screen.getByRole('menuitem', { name: 'More models' })
    expect(more).toHaveAttribute('aria-disabled', 'true')
    await user.click(more)
    expect(screen.queryByRole('combobox', { name: 'Search models' })).not.toBeInTheDocument()
    await user.keyboard('{End}{ArrowRight}{Enter}')
    expect(screen.queryByRole('combobox', { name: 'Search models' })).not.toBeInTheDocument()

    const effort = screen.getByRole('menuitem', { name: /Thinking/ })
    expect(effort).not.toHaveAttribute('aria-disabled')
    await user.click(effort)
    await user.click(screen.getByRole('menuitemradio', { name: 'High' }))
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
    expect(await modelButton('Model: Qwen 3 32B · High')).toBeInTheDocument()

    setStatus('exited')
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'Pi has exited')
  })

  it('a run that starts closes an open More models flyout', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: 'More models' }))
    expect(screen.getByRole('combobox', { name: 'Search models' })).toBeInTheDocument()
    act(() => {
      const key = usePiStore.getState().activeKey as string
      usePiStore.setState((s) => ({ sessions: { ...s.sessions, [key]: { ...s.sessions[key], status: 'running' } } }))
    })
    expect(screen.queryByRole('combobox', { name: 'Search models' })).not.toBeInTheDocument()
    expect(screen.getByRole('menu', { name: 'Models' })).toBeInTheDocument()
  })

  it('starring the highlighted last model in More models keeps the highlight on a row', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.favoriteModels', JSON.stringify(['ollama/qwen3:32b']))
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: 'More models' }))
    await user.keyboard('{ArrowDown}{ArrowDown}') // Llama -> GPT-OSS -> Devstral
    expect(screen.getByRole('combobox', { name: 'Search models' })).toHaveAttribute(
      'aria-activedescendant',
      screen.getByRole('option', { name: /Devstral/ }).id
    )
    await user.click(screen.getByRole('button', { name: 'Star Devstral' }))
    const gpt = screen.getByRole('option', { name: /GPT-OSS/ })
    expect(gpt).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('combobox', { name: 'Search models' })).toHaveAttribute('aria-activedescendant', gpt.id)
  })

  it('a failed set_model shows an error and keeps the active model', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    override = (cmd) => (cmd.type === 'set_model' ? { ok: false, error: 'model not found' } : undefined)
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't switch to Llama 3.3: model not found")
    expect(await modelButton('Model: Qwen 3 32B · Medium')).toBeInTheDocument()
  })

  it('an empty or failed model list shows an error', async () => {
    override = (cmd) => (cmd.type === 'get_available_models' ? { ok: true, data: { models: [] } } : undefined)
    render(<Controls />)
    await openIn('/a')
    expect(await screen.findByRole('alert')).toHaveTextContent('No models available')
    cleanup()
    override = (cmd) => (cmd.type === 'get_available_models' ? { ok: false, error: 'Pi is busy' } : undefined)
    render(<Controls />)
    await openIn('/b')
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't list models: Pi is busy")
  })

  it('applies the remembered model to new sessions only, and silently skips one that is gone', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await act(() => usePiStore.getState().openSession({ cwd: '/r', sessionFile: '/r/s.jsonl' }))
    await modelButton('Model: Qwen 3 32B · Medium')
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    await modelButton('Model: Llama 3.3')
    expect(sent('set_model')).toHaveLength(1)

    state.model = MODELS[0] // the next Pi starts on its default
    await openIn('/b')
    expect(await modelButton('Model: Llama 3.3')).toBeInTheDocument()
    expect(sent('set_model')).toHaveLength(2)

    // Re-activating a session doesn't apply it again.
    const b = usePiStore.getState().activeKey as string
    state.model = MODELS[0]
    act(() => usePiStore.getState().setActive('k1'))
    act(() => usePiStore.getState().setActive(b))
    await modelButton()
    await new Promise((r) => setTimeout(r, 50))
    expect(sent('set_model')).toHaveLength(2)

    localStorage.setItem('opm.lastModel', JSON.stringify({ provider: 'gone', id: 'x', name: 'Gone' }))
    await openIn('/c')
    expect(await modelButton('Model: Qwen 3 32B · Medium')).toBeInTheDocument()
    expect(sent('set_model')).toHaveLength(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('stored values', () => {
  it('ignores malformed values in localStorage', async () => {
    localStorage.setItem('opm.lastModel', JSON.stringify({ name: {} }))
    localStorage.setItem('opm.recentFolders', JSON.stringify([1, '/ok', { x: 1 }, '/ok', '']))
    localStorage.setItem('opm.favoriteModels', '{not json')
    localStorage.setItem('opm.recentModels', JSON.stringify([3, null, 'ollama/devstral']))
    const user = userEvent.setup()
    render(<Controls />)
    // The one valid folder is where Pi starts; the rest are ignored.
    await user.click(await screen.findByRole('button', { name: 'Folder: ok' }))
    expect(pi.open).toHaveBeenCalledWith({ cwd: '/ok' })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose another folder…'])
    await user.keyboard('{Escape}')
    await openIn('/a')
    await user.click(await modelButton('Model: Qwen 3 32B · Medium'))
    expect(topRows()).toEqual(['Qwen 3 32B', 'Devstral'])
    expect(sent('set_model')).toHaveLength(0)
  })

  it('a full or disabled localStorage never breaks picking or starring', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await modelButton())
    await user.click(screen.getByRole('button', { name: 'Star Qwen 3 32B' }))
    await user.click(screen.getByRole('menuitem', { name: /More models/ }))
    await user.click(screen.getByRole('option', { name: /GPT-OSS/ }))
    expect(await modelButton('Model: GPT-OSS 20B · Medium')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })
})

describe('menu placement', () => {
  const rect = (left: number, right: number): DOMRect =>
    ({ left, right, top: 0, bottom: 0, width: right - left, height: 0, x: left, y: 0, toJSON: () => ({}) }) as DOMRect

  it('shifts a menu left so it stays inside a narrow window, and again on resize', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(200, 420))
    await user.click(await modelButton())
    const pop = screen.getByRole('menu', { name: 'Models' })
    expect(pop.style.left).toBe('')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(300)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(pop).toHaveStyle({ left: '-128px' })
    vi.restoreAllMocks()
  })

  it('opens a flyout to the right, else to the left, else over the menu', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000)
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    const sides = (pos: Record<string, DOMRect>): void => {
      spy.mockImplementation(function (this: HTMLElement) {
        return pos[this.dataset.side ?? ''] ?? rect(100, 400)
      })
    }
    sides({ right: rect(400, 600) })
    await user.click(await modelButton())
    await user.click(screen.getByRole('menuitem', { name: /Thinking/ }))
    const flyout = screen.getByRole('menu', { name: 'Thinking' })
    expect(flyout).toHaveAttribute('data-side', 'right')

    sides({ right: rect(900, 1100), left: rect(100, 300) })
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(flyout).toHaveAttribute('data-side', 'left')

    sides({ right: rect(300, 1100), left: rect(-200, 100), over: rect(10, 300) })
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(flyout).toHaveAttribute('data-side', 'over')
    vi.restoreAllMocks()
  })
})

describe('model info', () => {
  it('formats context windows', () => {
    expect([40960, 65536, 131072, 128000, 32768, 1048576, 2_000_000].map(contextLabel)).toEqual([
      '40K',
      '64K',
      '128K',
      '128K',
      '32K',
      '1M',
      '2M'
    ])
  })
})

