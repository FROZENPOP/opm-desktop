// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RpcCommandInput, RpcResult } from '../../../../shared/ipc'
import { usePiStore } from '../../store'
import { Controls } from '.'

const model = (provider: string, id: string, name: string, reasoning = true): Record<string, unknown> => ({
  provider,
  id,
  name,
  reasoning,
  contextWindow: 131072
})
const MODELS = [
  model('ollama', 'qwen3:32b', 'Qwen 3 32B'),
  model('lmstudio', 'llama-3.3', 'Llama 3.3', false),
  model('ollama', 'gpt-oss:20b', 'GPT-OSS 20B')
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
    pickFolder: vi.fn(async () => null),
    readFile: vi.fn(async () => ({ text: '' })),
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
  usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined })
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

  it('offers the last five distinct folders, newest first, after a reload', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Controls />)
    for (const f of ['/a', '/b', '/c', '/d', '/e', '/f', '/b']) await openIn(f)
    unmount()

    usePiStore.setState({ activeKey: undefined }) // as after a restart: no session open
    render(<Controls />)
    await user.click(screen.getByRole('button', { name: 'Recent folders' }))
    const options = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['b/b', 'f/f', 'e/e', 'd/d', 'c/c', 'Choose another folder…'])

    await user.click(options[1])
    await waitFor(() => expect(pi.open).toHaveBeenLastCalledWith({ cwd: '/f' }))
    expect(pi.pickFolder).not.toHaveBeenCalled()
  })

  it('shows no recent-folders menu before any folder was used', () => {
    render(<Controls />)
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Recent folders' })).not.toBeInTheDocument()
  })

  it('with a session open, the menu starts a new session instead of changing the folder', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: 'Folder: a' }))
    expect(screen.getByRole('option', { name: 'New session in another folder…' })).toBeInTheDocument()
  })
})

describe('model picker', () => {
  it('lists models grouped by provider, filters, selects and shows the model from state', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    const button = await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })
    await user.click(button)

    const list = screen.getByRole('listbox', { name: 'Model: Qwen 3 32B' })
    expect(list.textContent).toBe('lmstudioLlama 3.3131Kollama' + 'Qwen 3 32B131KGPT-OSS 20B131K')
    expect(screen.getByRole('option', { name: /Qwen 3 32B/ })).toHaveAttribute('aria-selected', 'true')

    await user.type(screen.getByRole('combobox', { name: 'Search models' }), 'gpt')
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['GPT-OSS 20B131K'])
    await user.click(screen.getByRole('option', { name: /GPT-OSS/ }))

    expect(sent('set_model').at(-1)).toMatchObject({ provider: 'ollama', modelId: 'gpt-oss:20b' })
    expect(await screen.findByRole('button', { name: 'Model: GPT-OSS 20B' })).toBeInTheDocument()
  })

  it('is disabled while Pi is running', async () => {
    render(<Controls />)
    await openIn('/a')
    const button = await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })
    act(() => {
      const key = usePiStore.getState().activeKey as string
      usePiStore.setState((s) => ({ sessions: { ...s.sessions, [key]: { ...s.sessions[key], status: 'running' } } }))
    })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', "Can't change the model while Pi is working")
  })

  it('a failed set_model shows an error and keeps the active model', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    override = (cmd) => (cmd.type === 'set_model' ? { ok: false, error: 'model not found' } : undefined)
    await user.click(await screen.findByRole('button', { name: 'Model: Qwen 3 32B' }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't switch to Llama 3.3: model not found")
    expect(screen.getByRole('button', { name: 'Model: Qwen 3 32B' })).toBeInTheDocument()
  })

  it('an empty model list shows an error', async () => {
    override = (cmd) => (cmd.type === 'get_available_models' ? { ok: true, data: { models: [] } } : undefined)
    render(<Controls />)
    await openIn('/a')
    expect(await screen.findByRole('alert')).toHaveTextContent('No models available')
  })

  it('applies the remembered model to new sessions, and silently skips one that is gone', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: 'Model: Qwen 3 32B' }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    await screen.findByRole('button', { name: 'Model: Llama 3.3' })

    state.model = MODELS[0] // the next Pi starts on its default
    await openIn('/b')
    expect(await screen.findByRole('button', { name: 'Model: Llama 3.3' })).toBeInTheDocument()

    localStorage.setItem('opm.lastModel', JSON.stringify({ provider: 'gone', id: 'x', name: 'Gone' }))
    state.model = MODELS[0]
    const before = sent('set_model').length
    await openIn('/c')
    expect(await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })).toBeInTheDocument()
    expect(sent('set_model')).toHaveLength(before)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('thinking picker', () => {
  it("lists Pi's levels, sets one, and hides for a model without reasoning", async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: 'Thinking: medium' }))
    const options = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['off', 'low', 'medium', 'high'])
    await user.click(options[3])
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'high' })
    expect(await screen.findByRole('button', { name: 'Thinking: high' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Model:/ }))
    await user.click(screen.getByRole('option', { name: /Llama 3.3/ }))
    await screen.findByRole('button', { name: 'Model: Llama 3.3' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Thinking/ })).not.toBeInTheDocument())
  })
})

describe('keyboard', () => {
  it('each menu opens, moves, selects and closes from the keyboard, returning focus to its button', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await openIn('/b') // so the folder menu has a recent folder

    // Model: ArrowDown opens, the filter box has focus, arrows move, Enter picks.
    const modelButton = await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })
    modelButton.focus()
    await user.keyboard('{ArrowDown}')
    expect(modelButton).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('combobox', { name: 'Search models' })).toHaveFocus()
    await user.keyboard('{ArrowDown}{Enter}') // Qwen (selected) -> GPT-OSS
    expect(sent('set_model').at(-1)).toMatchObject({ modelId: 'gpt-oss:20b' })
    const newModelButton = await screen.findByRole('button', { name: 'Model: GPT-OSS 20B' })
    expect(newModelButton).toHaveFocus()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // Esc closes and returns focus.
    await user.keyboard('{Enter}')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(newModelButton).toHaveFocus()

    // Thinking: Space opens, the list has focus.
    const thinking = await screen.findByRole('button', { name: 'Thinking: medium' })
    thinking.focus()
    await user.keyboard(' ')
    expect(screen.getByRole('listbox')).toHaveFocus()
    await user.keyboard('{ArrowUp}{Enter}') // medium -> low
    expect(sent('set_thinking_level').at(-1)).toMatchObject({ level: 'low' })
    expect(await screen.findByRole('button', { name: 'Thinking: low' })).toHaveFocus()

    // Folder: Enter opens, Esc closes.
    const folder = screen.getByRole('button', { name: 'Folder: b' })
    folder.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('option', { name: /^a/ })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(folder).toHaveFocus()

    // Click outside closes.
    await user.click(folder)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.click(document.body)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})

describe('menu placement', () => {
  it('shifts a menu left so it stays inside a narrow window', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(300)
    vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 200, right: 420, top: 0, bottom: 0, width: 220, height: 0, x: 200, y: 0, toJSON: () => ({}) })
    await user.click(await screen.findByRole('button', { name: /^Thinking/ }))
    expect(screen.getByRole('listbox').parentElement).toHaveStyle({ left: '-128px' })
    vi.restoreAllMocks()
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
    await user.click(screen.getByRole('button', { name: 'Recent folders' }))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    act(() => usePiStore.setState({ opening: { cwd: '/elsewhere' } }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(pi.open).not.toHaveBeenCalled()
  })
})

describe('folder menus by keyboard', () => {
  it('Recent folders: ArrowDown opens, arrows move, Enter opens that folder, focus lands on the new chip', async () => {
    const user = userEvent.setup()
    localStorage.setItem('opm.recentFolders', JSON.stringify(['/a', '/b', '/c']))
    render(<Controls />)
    const recent = screen.getByRole('button', { name: 'Recent folders' })
    recent.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('listbox')).toHaveFocus()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}{Enter}') // a -> b -> c -> b
    await waitFor(() => expect(pi.open).toHaveBeenCalledWith({ cwd: '/b' }))
    expect(pi.open).toHaveBeenCalledTimes(1)
    // The recent menu is replaced by the session's folder chip; focus lands there.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Folder: b' })).toHaveFocus())
  })

  it('Folder (session open): End then Enter picks "New session in another folder…"', async () => {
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

  it('Esc in a menu is preventDefault-ed so it does not also stop a run', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: /^Thinking/ }))
    const notPrevented = fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
    expect(notPrevented).toBe(false)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})

describe('long paths', () => {
  it('keeps the folder name and shortens the path in the middle, with the full path in the tooltip', async () => {
    const user = userEvent.setup()
    const long = 'C:\\Users\\someone\\OneDrive\\course-name\\proj\\project-name\\project-name'
    localStorage.setItem('opm.recentFolders', JSON.stringify([long]))
    render(<Controls />)
    await user.click(screen.getByRole('button', { name: 'Recent folders' }))
    const option = screen.getAllByRole('option')[0]
    expect(option).toHaveAttribute('title', long)
    expect(option.firstChild).toHaveTextContent(/^project-name$/)
    expect(option.lastChild?.textContent).toMatch(/^C:\\Users\\som….*project-name$/)
    expect(option.lastChild?.textContent?.length).toBeLessThanOrEqual(36)
  })
})

describe('stored values', () => {
  it('ignores malformed values in localStorage', async () => {
    localStorage.setItem('opm.lastModel', JSON.stringify({ name: {} }))
    localStorage.setItem('opm.recentFolders', JSON.stringify([1, '/ok', { x: 1 }, '/ok', '']))
    const user = userEvent.setup()
    render(<Controls />)
    expect(screen.getByRole('button', { name: 'Model: Model' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Recent folders' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['ok/ok', 'Choose another folder…'])
    await openIn('/a')
    await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })
    expect(sent('set_model')).toHaveLength(0)

    localStorage.setItem('opm.recentFolders', '{not json')
    localStorage.setItem('opm.lastModel', '"a string"')
    cleanup()
    usePiStore.setState({ activeKey: undefined })
    render(<Controls />)
    expect(screen.queryByRole('button', { name: 'Recent folders' })).not.toBeInTheDocument()
  })

  it('a full or disabled localStorage never breaks picking', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    await user.click(await screen.findByRole('button', { name: 'Model: Qwen 3 32B' }))
    await user.click(screen.getByRole('option', { name: /GPT-OSS/ }))
    expect(await screen.findByRole('button', { name: 'Model: GPT-OSS 20B' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })
})

describe('model list and remembered model', () => {
  it('a failed listModels shows an error', async () => {
    override = (cmd) => (cmd.type === 'get_available_models' ? { ok: false, error: 'Pi is busy' } : undefined)
    render(<Controls />)
    await openIn('/a')
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't list models: Pi is busy")
  })

  it('resumed sessions and re-activated sessions keep their own model', async () => {
    localStorage.setItem('opm.lastModel', JSON.stringify({ provider: 'lmstudio', id: 'llama-3.3', name: 'Llama 3.3' }))
    render(<Controls />)
    await act(() => usePiStore.getState().openSession({ cwd: '/r', sessionFile: '/r/s.jsonl' }))
    await screen.findByRole('button', { name: 'Model: Qwen 3 32B' })
    expect(sent('set_model')).toHaveLength(0)

    await openIn('/n') // new: gets the remembered model once
    await screen.findByRole('button', { name: 'Model: Llama 3.3' })
    expect(sent('set_model')).toHaveLength(1)
    const n = usePiStore.getState().activeKey as string
    state.model = MODELS[0]
    act(() => usePiStore.getState().setActive('k1'))
    act(() => usePiStore.getState().setActive(n))
    await screen.findByRole('button', { name: /^Model:/ })
    await new Promise((r) => setTimeout(r, 50))
    expect(sent('set_model')).toHaveLength(1)
  })
})

describe('menu placement on resize', () => {
  it('re-clamps an open menu when the window shrinks', async () => {
    const user = userEvent.setup()
    render(<Controls />)
    await openIn('/a')
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 200, right: 420, top: 0, bottom: 0, width: 220, height: 0, x: 200, y: 0, toJSON: () => ({})
    })
    await user.click(await screen.findByRole('button', { name: /^Thinking/ }))
    const pop = screen.getByRole('listbox').parentElement as HTMLElement
    expect(pop.style.left).toBe('')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(300)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(pop).toHaveStyle({ left: '-128px' })
    vi.restoreAllMocks()
  })
})
