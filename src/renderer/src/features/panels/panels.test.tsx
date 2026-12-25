// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, RpcCommandInput } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState, type ToolRun } from '../../store'
import { ActivityPanel, ContextPanel, EnvironmentPanel } from '.'
import { useEnvironmentSummary } from './summary'

const STATS = {
  sessionId: 's',
  userMessages: 3,
  assistantMessages: 4,
  toolCalls: 6,
  toolResults: 6,
  totalMessages: 13,
  tokens: { input: 12000, output: 3400, cacheRead: 8000, cacheWrite: 500, total: 23900 },
  cost: 0,
  contextUsage: { tokens: 15400, contextWindow: 128000, percent: 12.03 }
}
const COMMANDS = [
  { name: 'permissions', description: 'Set the permission level', source: 'extension' },
  { name: 'opm-permissions', description: 'Set the permission level', source: 'extension' },
  { name: 'opm-undo', description: 'Put back the files', source: 'extension' },
  { name: 'fix-tests', description: 'Fix failing tests', source: 'prompt' },
  { name: 'skill:review', description: 'Review a diff', source: 'skill' }
]
const ENV = {
  cwd: 'C:\\code\\app',
  git: { branch: 'main', changedFiles: 3 },
  piVersion: '1.8.2',
  providers: [{ name: 'ollama', baseUrl: 'http://localhost:11434/v1', api: 'openai-completions', models: ['qwen3:8b'] }]
}

let auto = true
let pi: {
  send: ReturnType<typeof vi.fn<(key: string, cmd: RpcCommandInput) => Promise<unknown>>>
  getEnvironment: ReturnType<typeof vi.fn<(key: string) => Promise<unknown>>>
}

beforeEach(() => {
  localStorage.clear()
  auto = true
  pi = {
    send: vi.fn(async (_key: string, cmd: RpcCommandInput) => {
      if (cmd.type === 'get_session_stats') return { ok: true, data: STATS }
      if (cmd.type === 'get_state') return { ok: true, data: { autoCompactionEnabled: auto } }
      if (cmd.type === 'get_commands') return { ok: true, data: { commands: COMMANDS } }
      if (cmd.type === 'set_auto_compaction') auto = cmd.enabled === true
      return { ok: true, data: {} }
    }),
    getEnvironment: vi.fn(async () => ENV)
  }
  window.pi = pi as unknown as PiApi
  usePiStore.setState({ sessions: {}, activeKey: undefined })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const session = (key: string, patch: Partial<SessionState> = {}): SessionState => ({
  ...emptySession(key, `C:\\code\\${key}`),
  ...patch
})
function open(active: string, ...sessions: SessionState[]): void {
  usePiStore.setState({ sessions: Object.fromEntries(sessions.map((s) => [s.key, s])), activeKey: active })
}
const setStatus = (key: string, status: SessionState['status']): void =>
  act(() => usePiStore.setState((st) => ({ sessions: { ...st.sessions, [key]: { ...st.sessions[key], status } } })))
const calls = (type: string): RpcCommandInput[] => pi.send.mock.calls.map(([, c]) => c).filter((c) => c.type === type)

describe('ContextPanel', () => {
  it('renders used / window / percent, token totals and message counts from get_session_stats', async () => {
    open('a', session('a'))
    render(<ContextPanel />)
    expect(await screen.findByText('15.4k of 128k tokens · 12%')).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Context used' })).toHaveAttribute('aria-valuenow', '12')
    expect(screen.getByText('12,000')).toBeInTheDocument()
    expect(screen.getByText('3,400')).toBeInTheDocument()
    expect(screen.getByText('8,000')).toBeInTheDocument()
    expect(screen.getByText('3 user · 4 assistant · 13 total')).toBeInTheDocument()
    expect(screen.queryByText('Cost')).not.toBeInTheDocument() // zero cost is hidden
  })

  it('shows the cost when there is one', async () => {
    pi.send.mockImplementation(async () => ({ ok: true, data: { ...STATS, cost: 0.4512 } }))
    open('a', session('a'))
    render(<ContextPanel />)
    expect(await screen.findByText('$0.4512')).toBeInTheDocument()
  })

  it('refreshes when the run settles (agent_settled)', async () => {
    open('a', session('a', { status: 'running' }))
    render(<ContextPanel />)
    await screen.findByText('15.4k of 128k tokens · 12%')
    const before = calls('get_session_stats').length
    act(() => usePiStore.getState().applyEvent('a', { type: 'agent_settled' }))
    await vi.waitFor(() => expect(calls('get_session_stats').length).toBe(before + 1))
  })

  it('polls every 5 s while running, never while idle', async () => {
    vi.useFakeTimers()
    open('a', session('a'))
    render(<ContextPanel />)
    await act(() => vi.advanceTimersByTimeAsync(0))
    const idle = calls('get_session_stats').length
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(calls('get_session_stats').length).toBe(idle)

    setStatus('a', 'running')
    await act(() => vi.advanceTimersByTimeAsync(0))
    const started = calls('get_session_stats').length // one for the status change
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(calls('get_session_stats').length).toBe(started + 2)

    setStatus('a', 'idle')
    await act(() => vi.advanceTimersByTimeAsync(0))
    const settled = calls('get_session_stats').length
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(calls('get_session_stats').length).toBe(settled)
  })

  it('Compact now sends compact, and is disabled while running; it reads "Compacting…" while compacting', async () => {
    open('a', session('a', { status: 'running' }))
    render(<ContextPanel />)
    expect(await screen.findByRole('button', { name: 'Compact now' })).toBeDisabled()
    setStatus('a', 'compacting')
    expect(screen.getByRole('button', { name: 'Compacting…' })).toBeDisabled()
    setStatus('a', 'idle')
    await userEvent.click(screen.getByRole('button', { name: 'Compact now' }))
    expect(calls('compact')).toHaveLength(1)
  })

  it('a failed compact shows its error, also after the refresh that follows', async () => {
    pi.send.mockImplementation(async (_k: string, cmd: RpcCommandInput) =>
      cmd.type === 'compact' ? { ok: false, error: 'Nothing to compact.' } : { ok: true, data: STATS }
    )
    open('a', session('a'))
    render(<ContextPanel />)
    await userEvent.click(await screen.findByRole('button', { name: 'Compact now' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing to compact.')
    await vi.waitFor(() => expect(calls('get_session_stats').length).toBeGreaterThan(1))
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing to compact.')
  })

  it('the switch reflects get_state and sends set_auto_compaction', async () => {
    open('a', session('a'))
    render(<ContextPanel />)
    const sw = await screen.findByRole('switch', { name: 'Auto-compact' })
    await vi.waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'))
    await userEvent.click(sw)
    expect(calls('set_auto_compaction')).toEqual([{ type: 'set_auto_compaction', enabled: false }])
    await vi.waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'false'))
  })

  it('shows an error from Pi in the panel', async () => {
    pi.send.mockImplementation(async () => ({ ok: false, error: 'This session is not running.' }))
    open('a', session('a'))
    render(<ContextPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('This session is not running.')
  })

  it('says so when no session is open', () => {
    render(<ContextPanel />)
    expect(screen.getByText('Open a session to see its context.')).toBeInTheDocument()
  })
})

it('hidden characters in the name of a folder are spelled out in the panels, and copied as they are', async () => {
  const rlo = String.fromCodePoint(0x202e)
  open('a', session('a', { status: 'running', cwd: `/w/bidi${rlo}gnp.exe` }))
  const Summary = (): React.JSX.Element => <output>{useEnvironmentSummary()}</output>
  render(
    <>
      <EnvironmentPanel />
      <ActivityPanel pendingApprovals={{}} />
      <Summary />
    </>
  )
  expect(screen.getAllByText('/w/bidi⟨U+202E⟩gnp.exe')).toHaveLength(2)
  expect(screen.getByRole('status')).toHaveTextContent('bidi⟨U+202E⟩gnp.exe')
  expect(document.body.textContent).not.toContain(rlo)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Copy folder path' })) // its own clipboard, not the owner's
  expect(await navigator.clipboard.readText()).toBe(`/w/bidi${rlo}gnp.exe`)
})

describe('EnvironmentPanel', () => {
  it("another folder: asked again, and the old one's branch never stands under the new name; not known: it says so", async () => {
    open('a', session('a', { cwd: 'C:\\code\\app' }))
    const Summary = (): React.JSX.Element => <output>{useEnvironmentSummary()}</output>
    render(
      <>
        <EnvironmentPanel />
        <Summary />
      </>
    )
    expect(await screen.findByText('main · 3 changed')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('app · main')
    let say: (env: unknown) => void = () => {}
    pi.getEnvironment.mockImplementation(() => new Promise((r) => (say = r)))
    act(() => usePiStore.getState().setFolder('a', 'D:\\blog'))
    expect(screen.getByText('D:\\blog')).toBeInTheDocument()
    expect(screen.queryByText('main · 3 changed')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(/^blog$/)
    await act(async () => say({ ...ENV, cwd: 'D:\\blog', git: { branch: 'draft', changedFiles: 1 } }))
    expect(await screen.findByText('draft · 1 changed')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('blog · draft')
    act(() => usePiStore.getState().setFolder('a', null))
    await act(async () => say({ error: "The folder this session runs in isn't known right now. Try again." }))
    expect(within(screen.getByRole('region', { name: 'Environment' })).getByText('Folder not known')).toBeInTheDocument()
    expect(screen.getByText('Not known')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy folder path' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(/^Folder not known$/)
    expect(screen.queryByText(/blog/)).toBeNull()
  })

  it('renders folder, git, Pi version, model and endpoint, permission level and extensions', async () => {
    localStorage.setItem('opm.permissionLevel', 'auto-edit')
    open('a', session('a', { cwd: ENV.cwd, model: { provider: 'ollama', id: 'qwen3:8b' } }))
    render(<EnvironmentPanel />)
    expect(await screen.findByText('main · 3 changed')).toBeInTheDocument()
    expect(screen.getByText(ENV.cwd)).toBeInTheDocument()
    expect(screen.getByText('1.8.2')).toBeInTheDocument()
    expect(screen.getByText('ollama/qwen3:8b')).toBeInTheDocument()
    expect(screen.getByText('http://localhost:11434/v1')).toBeInTheDocument()
    expect(screen.getByText('Auto-accept edits')).toBeInTheDocument()
    expect(screen.getByText('OPM permissions, OPM subagents, OPM web, OPM context, OPM todo, OPM undo')).toBeInTheDocument()
    expect(pi.getEnvironment).toHaveBeenCalledWith('a')
  })

  it('groups Pi commands by source with their descriptions', async () => {
    open('a', session('a'))
    render(<EnvironmentPanel />)
    const ext = await screen.findByRole('list', { name: 'Extension commands' })
    expect(within(ext).getByText('/permissions')).toBeInTheDocument()
    // The app's internal opm- aliases are hidden.
    expect(within(ext).queryByText(/\/opm-/)).not.toBeInTheDocument()
    expect(within(ext).getByText(/Set the permission level/)).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Prompts' })).getByText('/fix-tests')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Skills' })).getByText('/skill:review')).toBeInTheDocument()
    expect(within(ext).queryByText('/fix-tests')).not.toBeInTheDocument()
  })

  it('outside a git repo, says so; refresh asks again; copy puts the folder on the clipboard', async () => {
    pi.getEnvironment.mockResolvedValue({ cwd: 'D:\\notes', providers: [] })
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    open('a', session('a', { cwd: 'D:\\notes' }))
    render(<EnvironmentPanel />)
    expect(await screen.findByText('Not a git repository')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await vi.waitFor(() => expect(pi.getEnvironment).toHaveBeenCalledTimes(2))
    await userEvent.click(screen.getByRole('button', { name: 'Copy folder path' }))
    expect(writeText).toHaveBeenCalledWith('D:\\notes')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('shows an environment error', async () => {
    pi.getEnvironment.mockResolvedValue({ error: 'This session is not running.' })
    open('a', session('a'))
    render(<EnvironmentPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('This session is not running.')
  })
})

describe('ActivityPanel', () => {
  const tool = (id: string, toolName: string, patch: Partial<ToolRun> = {}): ToolRun => ({
    toolCallId: id,
    toolName,
    args: {},
    state: 'running',
    ...patch
  })

  it('says so when the folder of a running session is not known', () => {
    open('a', session('a', { status: 'running', cwd: undefined }))
    render(<ActivityPanel pendingApprovals={{}} />)
    expect(screen.getByText('Folder not known')).toBeInTheDocument()
  })

  it('lists running sessions with running tools and elapsed time, subagent progress, queued messages and approvals', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    open(
      'idle',
      session('run', {
        name: 'Fix the build',
        status: 'running',
        tools: {
          t1: tool('t1', 'bash', { args: { command: 'npm run build' } }),
          t2: tool('t2', 'read', { state: 'done' }),
          t3: tool('t3', 'subagent', {
            args: { agent: 'scout', task: 'Find the entry point' },
            partialResult: {
              content: [{ type: 'text', text: 'scout: read file 1\nscout: read file 2\n' }],
              details: { mode: 'single', results: [{ agent: 'scout', status: 'running' }] }
            }
          })
        },
        queue: { steering: ['use pnpm'], followUp: ['then run the tests'] }
      }),
      session('waiting', { status: 'idle' }),
      session('idle', { status: 'idle' })
    )
    render(<ActivityPanel pendingApprovals={{ waiting: 2 }} />)
    act(() => vi.advanceTimersByTime(65_000))

    const rows = screen.getAllByRole('listitem').filter((li) => li.parentElement?.getAttribute('aria-label') === 'Activity')
    expect(rows).toHaveLength(2) // the idle session without approvals is not listed
    const run = rows[0]
    expect(within(run).getByText('Fix the build')).toBeInTheDocument()
    expect(within(run).getByText('Running · 1m 05s')).toBeInTheDocument()
    expect(within(run).getByText('C:\\code\\run')).toBeInTheDocument()
    expect(within(run).getByText('bash')).toBeInTheDocument()
    expect(within(run).queryByText('read')).not.toBeInTheDocument()
    expect(within(run).getAllByText('1m 05s')).toHaveLength(2) // bash and the subagent
    expect(within(run).getByText('subagent · scout')).toBeInTheDocument()
    expect(within(run).getByText('scout: read file 2')).toBeInTheDocument()
    expect(within(run).getByText('use pnpm')).toBeInTheDocument()
    expect(within(run).getByText('then run the tests')).toBeInTheDocument()
    expect(within(rows[1]).getByText('2 approvals waiting')).toBeInTheDocument()
  })

  it('lists each running helper of a parallel subagent call with its last output line', () => {
    const reply = (text: string): unknown => ({ role: 'assistant', content: [{ type: 'text', text }] })
    open(
      'run',
      session('run', {
        status: 'running',
        tools: {
          t1: tool('t1', 'subagent', {
            args: { tasks: [{ agent: 'scout', task: 'a' }, { agent: 'researcher', task: 'b' }, { agent: 'scout', task: 'c' }] },
            partialResult: {
              content: [{ type: 'text', text: '1 of 3 helpers finished.' }],
              details: {
                mode: 'parallel',
                results: [
                  { agent: 'scout', status: 'running', messages: [reply('looking in src\nfound main.ts')] },
                  { agent: 'researcher', status: 'completed', messages: [reply('done')] },
                  { agent: 'scout', status: 'running', messages: [] }
                ]
              }
            }
          })
        }
      })
    )
    render(<ActivityPanel pendingApprovals={{}} />)
    const item = screen.getByText('subagent').closest('li') as HTMLElement
    const lines = Array.from(item.children).slice(1).map((d) => d.textContent)
    expect(lines).toEqual(['scout · found main.ts', 'scout'])
    expect(within(item).queryByText(/researcher/)).not.toBeInTheDocument()
    expect(within(item).queryByText(/helpers finished/)).not.toBeInTheDocument()
  })

  it('clicking a session makes it active', async () => {
    open('b', session('a', { status: 'running', name: 'Session A' }), session('b'))
    render(<ActivityPanel pendingApprovals={{}} />)
    await userEvent.click(screen.getByRole('button', { name: /Session A/ }))
    expect(usePiStore.getState().activeKey).toBe('a')
  })

  describe('todo list', () => {
    const items = (done: number[]): { id: number; text: string; done: boolean }[] =>
      ['Read the README', 'Find the entry point', 'Fix the failing test', 'Run the tests', 'Update the changelog'].map(
        (text, i) => ({ id: i + 1, text, done: done.includes(i + 1) })
      )
    const todoRun = (id: string, todos: ReturnType<typeof items>, action = 'toggle'): ToolRun =>
      tool(id, 'todo', {
        state: 'done',
        result: { content: [{ type: 'text', text: 'ok' }], details: { action, todos, nextId: todos.length + 1 } }
      })
    const todoMessage = (todos: ReturnType<typeof items>): SessionState['messages'][number] =>
      ({
        role: 'toolResult',
        toolCallId: 'm1',
        toolName: 'todo',
        content: [{ type: 'text', text: 'ok' }],
        details: { action: 'toggle', todos, nextId: 6 },
        isError: false,
        timestamp: 1
      }) as SessionState['messages'][number]
    const marks = (): string[] =>
      within(screen.getByRole('region', { name: 'Tasks' }))
        .getAllByRole('listitem')
        .map((li) => `${within(li).getByRole('img').getAttribute('aria-label')}: ${li.textContent}`)

    it('shows the latest todo result of the active session: "Tasks 2/5" and each item with its mark', () => {
      open(
        'a',
        session('a', {
          tools: {
            c1: todoRun('c1', items([]).slice(0, 2), 'add'),
            c2: tool('c2', 'read', { state: 'done', result: { content: [], details: { todos: [] } } }),
            c3: todoRun('c3', items([1, 3]))
          }
        })
      )
      render(<ActivityPanel pendingApprovals={{}} />)
      expect(screen.getByRole('heading', { name: 'Tasks 2/5' })).toBeInTheDocument()
      expect(marks()).toEqual([
        'Done: Read the README',
        'Not done: Find the entry point',
        'Done: Fix the failing test',
        'Not done: Run the tests',
        'Not done: Update the changelog'
      ])
      expect(screen.queryByText('Nothing running.')).not.toBeInTheDocument()
    })

    it('a later result replaces the list', () => {
      open('a', session('a', { status: 'running', tools: { c1: todoRun('c1', items([1, 3])) } }))
      render(<ActivityPanel pendingApprovals={{}} />)
      const add = (run: ToolRun): void =>
        act(() =>
          usePiStore.setState((st) => ({
            sessions: { a: { ...st.sessions.a, tools: { ...st.sessions.a.tools, [run.toolCallId]: run } } }
          }))
        )
      add(todoRun('c2', items([1, 2, 3, 4]).slice(0, 4)))
      expect(screen.getByRole('heading', { name: 'Tasks 4/4' })).toBeInTheDocument()
      expect(marks()).toHaveLength(4)
      // A todo call still running (no result yet) keeps the list from the one before it.
      add(tool('c3', 'todo'))
      expect(screen.getByRole('heading', { name: 'Tasks 4/4' })).toBeInTheDocument()
    })

    it('a resumed session shows its list from its toolResult messages', () => {
      open('a', session('a', { messages: [todoMessage(items([]).slice(0, 1)), todoMessage(items([2, 5]))] }))
      render(<ActivityPanel pendingApprovals={{}} />)
      expect(screen.getByRole('heading', { name: 'Tasks 2/5' })).toBeInTheDocument()
      expect(marks()[1]).toBe('Done: Find the entry point')
    })

    it("shows every running session's list, but not an idle session that is not active", () => {
      open(
        'b',
        session('a', { name: 'Running one', status: 'running', tools: { c1: todoRun('c1', items([1])) } }),
        session('b', { name: 'Active one' }),
        session('c', { name: 'Idle one', tools: { c1: todoRun('c1', items([1, 2])) } })
      )
      render(<ActivityPanel pendingApprovals={{}} />)
      expect(screen.getAllByRole('region', { name: 'Tasks' })).toHaveLength(1)
      expect(screen.getByRole('heading', { name: 'Tasks 1/5' })).toBeInTheDocument()
      expect(screen.queryByText('Idle one')).not.toBeInTheDocument()
    })

    it('a session without todo results, or with a cleared list, shows no list', () => {
      open('a', session('a', { status: 'running', tools: { c1: tool('c1', 'bash') } }), session('b'))
      render(<ActivityPanel pendingApprovals={{}} />)
      expect(screen.queryByRole('region', { name: 'Tasks' })).not.toBeInTheDocument()
      cleanup()
      open('a', session('a', { tools: { c1: todoRun('c1', [], 'clear') } }))
      render(<ActivityPanel pendingApprovals={{}} />)
      expect(screen.getByText('Nothing running.')).toBeInTheDocument()
    })
  })

  it('says "Nothing running." when nothing is', () => {
    open('a', session('a'))
    render(<ActivityPanel pendingApprovals={{}} />)
    expect(screen.getByText('Nothing running.')).toBeInTheDocument()
  })
})
