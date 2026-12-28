import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoveResult, PiApi, PiEvent, SessionKey, SessionSummary } from '../../../shared/ipc'
import type { ExitInfo } from '../../../shared/ipc'
import { connectPi, errorMessage, usePiStore } from '.'

function fakeApi(): PiApi & {
  emit: (k: SessionKey, e: PiEvent) => void
  exit: (k: SessionKey, info: ExitInfo) => void
} {
  let onEvent: ((k: SessionKey, e: PiEvent) => void) | undefined
  let onExit: ((k: SessionKey, info: ExitInfo) => void) | undefined
  return {
    open: vi.fn(async () => ({ key: 'k1' })),
    close: vi.fn(async () => {}),
    send: vi.fn(async (_k, cmd) =>
      cmd.type === 'get_state'
        ? { ok: true as const, data: { sessionName: 'n', thinkingLevel: 'low', isStreaming: false, isCompacting: false } }
        : cmd.type === 'get_messages'
          ? { ok: true as const, data: { messages: [{ role: 'user', content: 'old', timestamp: 1 }] } }
          : { ok: false as const, error: 'Agent is streaming' }
    ) as PiApi['send'],
    onEvent: (cb) => {
      onEvent = cb
      return () => (onEvent = undefined)
    },
    onExit: (cb) => {
      onExit = cb
      return () => (onExit = undefined)
    },
    listSessions: async () => ({ sessions: [], unreadable: 0 }),
    renameSession: async () => {},
    deleteSession: async () => {},
    moveSession: vi.fn(async (_f: string, cwd: string): Promise<MoveResult> => ({ file: `${cwd}\\s.jsonl` })),
    pickFolder: async () => null,
    readFile: async () => ({ error: 'Not implemented yet' }),
    readImage: async () => ({ error: 'Not implemented yet' }),
    respondExtensionUi: async () => {},
    voiceStatus: async () => ({ ready: false, reason: '' }),
    transcribe: async () => ({ error: '' }),
    getEnvironment: async () => ({ error: '' }),
    emit: (k, e) => onEvent?.(k, e),
    exit: (k, info) => onExit?.(k, info)
  }
}

describe('store actions', () => {
  let pi: ReturnType<typeof fakeApi>
  beforeEach(() => {
    pi = fakeApi()
    vi.stubGlobal('window', { pi })
    usePiStore.getState().dropSession('k1') // with what the store knows of its queue
    usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined })
  })

  it('opens a session, refreshes state and loads messages when resuming', async () => {
    const key = await usePiStore.getState().openSession({ cwd: 'C:\\w', sessionFile: 'C:\\s.jsonl' })
    const s = usePiStore.getState().sessions[key!]
    expect(usePiStore.getState().activeKey).toBe('k1')
    expect(s).toMatchObject({ name: 'n', thinkingLevel: 'low', status: 'idle' })
    expect(s.messages).toHaveLength(1)
  })

  it('a failed send lands in state.error', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    await usePiStore.getState().prompt('k1', 'hi')
    expect(usePiStore.getState().sessions.k1.error).toBe('Agent is streaming')
  })

  it('a rejected send lands in state.error', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    vi.mocked(pi.send).mockRejectedValueOnce(new Error('ipc down'))
    await usePiStore.getState().steer('k1', 'x')
    expect(usePiStore.getState().sessions.k1.error).toBe('ipc down')
  })

  it('a process exit sets status exited with the stderr tail', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    usePiStore.getState().applyExit('k1', { code: 1, stderrTail: 'model not found' })
    expect(usePiStore.getState().sessions.k1).toMatchObject({ status: 'exited' })
    expect(usePiStore.getState().sessions.k1.error).toContain('model not found')
  })

  it('after an exit, a failed action keeps the exit reason in error and puts its own message in actionError', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    usePiStore.getState().applyExit('k1', { code: 3, stderrTail: 'out of memory' })
    vi.mocked(pi.send).mockResolvedValueOnce({ ok: false, error: 'This session is not running' })
    expect(await usePiStore.getState().prompt('k1', 'hi')).toBe(false)
    expect(usePiStore.getState().sessions.k1).toMatchObject({
      error: 'Pi exited (code 3).\nout of memory',
      actionError: 'This session is not running'
    })
  })

  it('renames an exited session through its file, and a live one through Pi', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w', sessionFile: 'C:\\s.jsonl' })
    vi.mocked(pi.send).mockClear()
    pi.renameSession = vi.fn(async () => {})
    usePiStore.getState().applyExit('k1', { code: 1, stderrTail: '' })
    expect(await usePiStore.getState().renameSession('k1', 'Dead name')).toEqual({ ok: true, data: undefined })
    expect(pi.renameSession).toHaveBeenCalledWith('C:\\s.jsonl', 'Dead name')
    expect(pi.send).not.toHaveBeenCalled()
    expect(usePiStore.getState().sessions.k1).toMatchObject({ name: 'Dead name', error: 'Pi exited (code 1).' })
    vi.mocked(pi.renameSession).mockRejectedValueOnce(new Error('disk full'))
    expect(await usePiStore.getState().renameSession('k1', 'x')).toEqual({ ok: false, error: 'disk full' })
  })

  it('connectPi routes events through the reducer', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    const off = connectPi(pi)
    pi.emit('k1', { type: 'agent_start' })
    expect(usePiStore.getState().sessions.k1.status).toBe('running')
    off()
  })

  it('an open failure lands in the store error', async () => {
    vi.mocked(pi.open).mockRejectedValueOnce(new Error('Folder does not exist.'))
    expect(await usePiStore.getState().openSession({ cwd: 'nope' })).toBeUndefined()
    expect(usePiStore.getState().error).toBe('Folder does not exist.')
  })

  it('an exit that arrives before open resolves still shows exited with the real reason', async () => {
    const off = connectPi(pi)
    vi.mocked(pi.open).mockImplementationOnce(async () => {
      pi.exit('k1', { code: 1, stderrTail: "'no-such-binary-xyz' is not recognized" })
      return { key: 'k1' }
    })
    await usePiStore.getState().openSession({ cwd: 'C:\\w' })
    const s = usePiStore.getState().sessions.k1
    expect(s.status).toBe('exited')
    expect(s.error).toBe("Pi exited (code 1).\n'no-such-binary-xyz' is not recognized")
    off()
  })

  it('strips the Electron IPC prefix from errors', () => {
    const e = new Error("Error invoking remote method 'pi:open': Error: Folder does not exist.")
    expect(errorMessage(e)).toBe('Folder does not exist.')
    expect(errorMessage(new Error('plain'))).toBe('plain')
  })

  it('exposes opening while open is pending and clears it on success and failure', async () => {
    let finish: (v: { key: string }) => void = () => {}
    vi.mocked(pi.open).mockImplementationOnce(() => new Promise((r) => (finish = r)))
    const pending = usePiStore.getState().openSession({ cwd: 'C:/w' })
    expect(usePiStore.getState().opening).toEqual({ cwd: 'C:/w' })
    finish({ key: 'k1' })
    await pending
    expect(usePiStore.getState().opening).toBeUndefined()

    vi.mocked(pi.open).mockRejectedValueOnce(new Error('Pi did not answer within 30 s.'))
    await usePiStore.getState().openSession({ cwd: 'C:/x' })
    expect(usePiStore.getState()).toMatchObject({ opening: undefined, error: 'Pi did not answer within 30 s.' })
  })

  it('the exit of a closed session does not leak into a later session', async () => {
    const off = connectPi(pi)
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    vi.mocked(pi.close).mockImplementationOnce(async () => pi.exit('k1', { code: 0, stderrTail: '' }))
    await usePiStore.getState().closeSession('k1')
    await usePiStore.getState().openSession({ cwd: 'C:/w' }) // the fake reuses key k1
    expect(usePiStore.getState().sessions.k1.status).toBe('idle')
    off()
  })

  const queueApi = (queue: { steering: string[]; followUp: string[] }, failOn?: string): void => {
    vi.mocked(pi.send).mockClear()
    vi.mocked(pi.send).mockImplementation(async (_k, cmd) =>
      cmd.type === 'clear_queue'
        ? { ok: true as const, data: structuredClone(queue) as never }
        : cmd.message === failOn
          ? { ok: false as const, error: 'nope' }
          : { ok: true as const, data: undefined as never }
    )
  }
  const sent = (): unknown[] => vi.mocked(pi.send).mock.calls.map(([, c]) => c)
  const plain = (...texts: string[]): unknown[] => texts.map((text) => ({ text, attachments: [] }))

  it('removeQueued matches by text against what clear_queue returned, and re-queues the rest in order', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    usePiStore.getState().applyEvent('k1', { type: 'queue_update', steering: ['s0', 's1', 's2'], followUp: ['f1'] } as unknown as PiEvent)
    // Pi delivers 's0' between the click and clear_queue: the UI's index 2 would now point at nothing.
    queueApi({ steering: ['s1', 's2'], followUp: ['f1'] })
    expect(await usePiStore.getState().removeQueued('k1', 'steering', 2, 's2')).toEqual([])
    expect(sent()).toEqual([
      { type: 'clear_queue' },
      { type: 'steer', message: 's1' },
      { type: 'follow_up', message: 'f1' }
    ])
  })

  it('removeQueued returns the texts it could not re-queue', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    usePiStore.getState().applyEvent('k1', { type: 'queue_update', steering: ['s1', 's2'], followUp: ['f1'] } as unknown as PiEvent)
    queueApi({ steering: ['s1', 's2'], followUp: ['f1'] }, 's2')
    expect(await usePiStore.getState().removeQueued('k1', 'steering', 0, 's1')).toEqual(plain('s2', 'f1'))
  })

  it('abort sends clear_queue before abort and returns the cleared texts', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    queueApi({ steering: ['s1'], followUp: ['f1', 'f2'] })
    expect(await usePiStore.getState().abort('k1')).toEqual(plain('s1', 'f1', 'f2'))
    expect(sent()).toEqual([{ type: 'clear_queue' }, { type: 'abort' }])
  })

  it('prompt resolves false when Pi rejects it', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    expect(await usePiStore.getState().prompt('k1', 'hi')).toBe(false)
  })

  it('openDiff and closeDiff set and clear diffTarget on the active session', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    usePiStore.getState().openDiff('call_7')
    expect(usePiStore.getState().sessions.k1.diffTarget).toBe('call_7')
    usePiStore.getState().closeDiff()
    expect(usePiStore.getState().sessions.k1.diffTarget).toBeUndefined()
  })

  it('diffRequest counts every openDiff call, also a repeat of the target already shown', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    const start = usePiStore.getState().diffRequest
    usePiStore.getState().openDiff('call_7')
    usePiStore.getState().openDiff('call_7')
    expect(usePiStore.getState().diffRequest).toBe(start + 2)
    usePiStore.getState().closeDiff()
    expect(usePiStore.getState().diffRequest).toBe(start + 2)
  })

  it('renameSession, listModels and listThinkingLevels send their commands and return the result', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    const off = connectPi(pi)
    vi.mocked(pi.send).mockImplementation(async (k, cmd) => {
      if (cmd.type === 'set_session_name') pi.emit(k, { type: 'session_info_changed', name: String(cmd.name) }) // Pi says it, then answers
      return { ok: true as const, data: { echo: cmd.type } as never }
    })
    expect(await usePiStore.getState().renameSession('k1', 'New name')).toEqual({ ok: true, data: { echo: 'set_session_name' } })
    expect(usePiStore.getState().sessions.k1.name).toBe('New name')
    expect(pi.send).toHaveBeenCalledWith('k1', { type: 'set_session_name', name: 'New name' }) // live: through Pi
    expect(await usePiStore.getState().listModels('k1')).toEqual({ ok: true, data: { echo: 'get_available_models' } })
    expect(await usePiStore.getState().listThinkingLevels('k1')).toEqual({
      ok: true,
      data: { echo: 'get_available_thinking_levels' }
    })
    expect((await usePiStore.getState().setThinkingLevel('k1', 'high')).ok).toBe(true)
    off()
  })

  it('refuses a second openSession while one is pending: exactly one open call', async () => {
    let finish: (v: { key: string }) => void = () => {}
    vi.mocked(pi.open).mockImplementationOnce(() => new Promise((r) => (finish = r)))
    const first = usePiStore.getState().openSession({ cwd: 'C:/w' })
    expect(await usePiStore.getState().openSession({ cwd: 'C:/other' })).toBeUndefined()
    finish({ key: 'k1' })
    expect(await first).toBe('k1')
    expect(pi.open).toHaveBeenCalledTimes(1)
  })

  it('1. prompt, steer and followUp pass images to Pi; without images there is no images field', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    vi.mocked(pi.send).mockClear()
    vi.mocked(pi.send).mockResolvedValue({ ok: true, data: {} })
    const images = [{ type: 'image' as const, data: 'iVBORw0KGgo=', mimeType: 'image/png' }]
    await usePiStore.getState().prompt('k1', 'look', images)
    await usePiStore.getState().steer('k1', 'this', images)
    await usePiStore.getState().followUp('k1', 'later', images)
    await usePiStore.getState().prompt('k1', 'plain', [])
    expect(vi.mocked(pi.send).mock.calls.map((c) => c[1])).toEqual([
      { type: 'prompt', message: 'look', images },
      { type: 'steer', message: 'this', images },
      { type: 'follow_up', message: 'later', images },
      { type: 'prompt', message: 'plain' }
    ])
  })

  it("model.input comes from get_state's model and from set_model's answer", async () => {
    vi.mocked(pi.send).mockImplementation(async (_k, cmd) =>
      cmd.type === 'get_state'
        ? { ok: true as const, data: { model: { provider: 'p', id: 'vision', input: ['text', 'image'] } } as never }
        : { ok: true as const, data: { provider: 'p', id: 'plain', input: ['text'] } as never }
    )
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    expect(usePiStore.getState().sessions.k1.model).toEqual({ provider: 'p', id: 'vision', input: ['text', 'image'] })
    await usePiStore.getState().setModel('k1', 'p', 'plain')
    expect(usePiStore.getState().sessions.k1.model).toEqual({ provider: 'p', id: 'plain', input: ['text'] })
  })

  it('user messages keep their images through the reducer', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    const message = {
      role: 'user' as const,
      content: [{ type: 'text' as const, text: 'look' }, { type: 'image' as const, data: 'AAAA', mimeType: 'image/png' }],
      timestamp: 5
    }
    usePiStore.getState().applyEvent('k1', { type: 'message_start', message })
    usePiStore.getState().applyEvent('k1', { type: 'message_end', message })
    expect(usePiStore.getState().sessions.k1.messages).toEqual([message])
  })

  it('steer and followUp resolve false when Pi rejects them', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    expect(await usePiStore.getState().steer('k1', 'x')).toBe(false)
    expect(await usePiStore.getState().followUp('k1', 'x')).toBe(false)
  })
})

describe('at most one empty session', () => {
  let pi: ReturnType<typeof fakeApi>
  let n = 0
  let listed: SessionSummary[]
  const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()
  beforeEach(() => {
    pi = fakeApi()
    n = 0
    vi.mocked(pi.open).mockImplementation(async () => ({ key: `e${++n}` }))
    // Pi reports the file it would write; for a new session it may not exist yet.
    vi.mocked(pi.send).mockImplementation(async (k, cmd) =>
      cmd.type === 'get_state'
        ? ({ ok: true, data: { sessionFile: `C:/sessions/${k}.jsonl`, isStreaming: false, isCompacting: false } } as never)
        : ({ ok: true, data: { messages: [] } } as never)
    )
    pi.deleteSession = vi.fn(async () => {})
    listed = [{ file: 'C:/sessions/old talk.jsonl', id: 'old', cwd: 'C:/w', updatedAt: 0 }] // told as if nothing were in it
    pi.listSessions = vi.fn(async () => ({
      // The empty ones' files are there, as from a Pi that writes them at once.
      sessions: [...[1, 2, 3].map((i) => ({ file: `C:\\sessions\\e${i}.jsonl`, id: `e${i}`, cwd: 'C:/w', updatedAt: 0 })), ...listed],
      unreadable: 0
    }))
    vi.stubGlobal('window', { pi })
    for (let i = 1; i < 10; i++) usePiStore.getState().setDraft(`e${i}`, false) // keys repeat across tests
    usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined, composerFocus: 0, launched: false })
  })

  it('a new session in the empty one’s folder reuses it: no second Pi, the composer gets focus', async () => {
    const a = await st().openSession({ cwd: 'C:/w' })
    const focus = st().composerFocus
    expect(await st().openSession({ cwd: 'c:/W' })).toBe(a)
    expect(pi.open).toHaveBeenCalledTimes(1)
    expect(st().activeKey).toBe(a)
    expect(st().composerFocus).toBe(focus + 1)
  })

  it('a new session in another folder closes the empty one and deletes the file its Pi wrote', async () => {
    const a = await st().openSession({ cwd: 'C:/w' })
    const b = await st().openSession({ cwd: 'C:/x' })
    expect(pi.close).toHaveBeenCalledWith(a)
    expect(pi.deleteSession).toHaveBeenCalledWith(`C:/sessions/${a}.jsonl`)
    expect(Object.keys(st().sessions)).toEqual([b])
    expect(st().error).toBeUndefined()
  })

  it('resuming a session from the sidebar closes the empty one', async () => {
    const a = await st().openSession({ cwd: 'C:/w' })
    await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/old.jsonl' })
    expect(pi.close).toHaveBeenCalledWith(a)
    expect(pi.open).toHaveBeenCalledTimes(2)
  })

  it('switching to another open session closes the empty one', async () => {
    const a = await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/old.jsonl' })
    const b = await st().openSession({ cwd: 'C:/w' })
    st().setActive(a)
    await vi.waitFor(() => expect(pi.close).toHaveBeenCalledWith(b))
    expect(Object.keys(st().sessions)).toEqual([a])
    await vi.waitFor(() => expect(pi.deleteSession).toHaveBeenCalledTimes(1))
  })

  it('a session with a message, or a resumed one, is never closed or deleted by this', async () => {
    const a = await st().openSession({ cwd: 'C:/w' })
    st().applyEvent(a!, { type: 'message_start', message: { role: 'user', content: 'hi', timestamp: 1 } })
    const b = await st().openSession({ cwd: 'C:/w' })
    expect(b).not.toBe(a)
    const c = await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/old.jsonl' }) // closes b only
    await st().openSession({ cwd: 'C:/x' })
    expect(vi.mocked(pi.close).mock.calls.map(([k]) => k)).toEqual([b])
    expect(st().sessions[a!]).toBeDefined()
    expect(st().sessions[c!]).toBeDefined()
    expect(pi.deleteSession).toHaveBeenCalledTimes(1)
  })

  it('a file Pi never wrote is not an error', async () => {
    pi.deleteSession = vi.fn(async () => {
      throw new Error("Error invoking remote method 'sessions:delete': Error: Session file not found.")
    })
    await st().openSession({ cwd: 'C:/w' })
    await st().openSession({ cwd: 'C:/x' })
    expect(st().error).toBeUndefined()
  })

  // Each condition alone keeps a new session from being closed as empty when the user switches away from it.
  const kept = async (make: (key: string) => void): Promise<void> => {
    const saved = await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/old.jsonl' })
    const fresh = await st().openSession({ cwd: 'C:/w' })
    make(fresh!)
    st().setActive(saved)
    await Promise.resolve()
    expect(pi.close).not.toHaveBeenCalled()
    expect(Object.keys(st().sessions).sort()).toEqual([saved, fresh].sort())
  }
  it('unsent text or attachments keep it', () => kept((k) => st().setDraft(k, true)))
  it('a run going keeps it', () =>
    kept((k) => usePiStore.setState((s) => ({ sessions: { ...s.sessions, [k]: { ...s.sessions[k], status: 'running' } } }))))
  it('queued steering keeps it', () =>
    kept((k) =>
      usePiStore.setState((s) => ({ sessions: { ...s.sessions, [k]: { ...s.sessions[k], queue: { steering: ['go'], followUp: [] } } } }))
    ))
  it('a queued follow-up keeps it', () =>
    kept((k) =>
      usePiStore.setState((s) => ({ sessions: { ...s.sessions, [k]: { ...s.sessions[k], queue: { steering: [], followUp: ['then'] } } } }))
    ))
  // A new session's Pi can go on in an old conversation: an extension moves it, and Pi says nothing.
  const OLD = 'C:/sessions/old talk.jsonl'
  const goesTo = (key: string, file: string, messages: () => Promise<unknown[]>): void =>
    void vi.mocked(pi.send).mockImplementation(async (k, cmd) =>
      cmd.type === 'get_state'
        ? ({ ok: true, data: { sessionFile: k === key ? file : 'C:/sessions/another.jsonl', messageCount: 2, isStreaming: false, isCompacting: false } } as never)
        : ({ ok: true, data: { messages: k === key ? await messages() : [] } } as never)
    )
  const leave = async (): Promise<void> => {
    await st().openSession({ cwd: 'C:/elsewhere', sessionFile: 'C:/sessions/another.jsonl' })
    await new Promise((r) => setTimeout(r))
  }
  it.each([
    ['its messages are still coming', () => new Promise<unknown[]>(() => {}), true],
    ['its messages could not be loaded', async () => Promise.reject(new Error('no')), true],
    ['Pi shows none, back at its start', async () => [], true],
    ['only its state was asked for (another model was picked)', async () => [], false]
  ])('gone on in an old conversation, left while %s: that file never goes to the Trash', async (_, messages, withMessages) => {
    const key = (await st().openSession({ cwd: 'C:/w' }))!
    goesTo(key, OLD, messages)
    void st().refreshState(key, withMessages)
    await vi.waitFor(() => expect(st().sessions[key].sessionFile).toBe(OLD))
    await leave()
    expect(st().sessions[key]).toBeDefined() // it is a conversation like any other
    expect(pi.deleteSession).not.toHaveBeenCalled()
  })

  it('left while its messages are asked for again: it may have some, so it is kept', async () => {
    const saved = await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/another.jsonl' })
    const key = (await st().openSession({ cwd: 'C:/w' }))!
    const answers = vi.mocked(pi.send).getMockImplementation()!
    vi.mocked(pi.send).mockImplementation((k, cmd) => (cmd.type === 'get_messages' ? new Promise(() => {}) : answers(k, cmd)) as never)
    void st().refreshState(key, true)
    st().setActive(saved)
    await new Promise((r) => setTimeout(r))
    expect(pi.close).not.toHaveBeenCalled()
  })

  it('one whose Pi has messages the window knows nothing of is kept', async () => {
    goesTo('e1', OLD, async () => [])
    await st().openSession({ cwd: 'C:/w' })
    await leave()
    expect(pi.deleteSession).not.toHaveBeenCalled()
  })

  it.each([{ firstPrompt: 'from the phone, a moment ago' }, { name: 'Named' }])('a file with something in it is kept, whatever the window thinks: %o', async (has) => {
    await st().openSession({ cwd: 'C:/w' })
    vi.mocked(pi.listSessions).mockResolvedValue({ sessions: [{ file: 'c:/sessions/E1.jsonl', id: 'e1', cwd: 'C:/w', updatedAt: 0, ...has }], unreadable: 0 })
    await st().openSession({ cwd: 'C:/x' })
    expect(pi.close).toHaveBeenCalledWith('e1')
    expect(pi.deleteSession).not.toHaveBeenCalled()
  })

  it('a list that can not be read, or without the file: nothing is deleted, and nothing is said', async () => {
    await st().openSession({ cwd: 'C:/w' })
    vi.mocked(pi.listSessions).mockRejectedValueOnce(new Error('no'))
    await st().openSession({ cwd: 'C:/x' })
    vi.mocked(pi.listSessions).mockResolvedValueOnce({ sessions: [], unreadable: 0 })
    await st().openSession({ cwd: 'C:/y' })
    expect(pi.close).toHaveBeenCalledTimes(2)
    expect(pi.deleteSession).not.toHaveBeenCalled()
    expect(st().error).toBeUndefined()
  })

  it('a cleared draft makes it empty again', async () => {
    const saved = await st().openSession({ cwd: 'C:/w', sessionFile: 'C:/sessions/old.jsonl' })
    const fresh = await st().openSession({ cwd: 'C:/w' })
    st().setDraft(fresh!, true)
    st().setDraft(fresh!, false)
    st().setActive(saved)
    await vi.waitFor(() => expect(pi.close).toHaveBeenCalledWith(fresh))
  })
})

describe('launch auto-start and waiting for an open', () => {
  let pi: ReturnType<typeof fakeApi>
  let n = 0
  const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()
  beforeEach(() => {
    pi = fakeApi()
    n = 0
    vi.mocked(pi.open).mockImplementation(async () => ({ key: `l${++n}` }))
    vi.stubGlobal('window', { pi })
    usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined, launched: false })
  })

  it('runs once per app run, and only with no session open', async () => {
    await st().startAtLaunch('C:/w')
    expect(pi.open).toHaveBeenCalledTimes(1)
    await st().closeSession('l1') // no sessions again: still no second start
    await st().startAtLaunch('C:/w')
    expect(pi.open).toHaveBeenCalledTimes(1)

    usePiStore.setState({ launched: false })
    await st().openSession({ cwd: 'C:/x', sessionFile: 'C:/s.jsonl' })
    await st().startAtLaunch('C:/w') // a session is open: nothing
    expect(pi.open).toHaveBeenCalledTimes(2)
  })

  it('reports why the launch open failed', async () => {
    vi.mocked(pi.open).mockRejectedValueOnce(new Error("Error invoking remote method 'pi:open': Error: Folder does not exist."))
    expect(await st().startAtLaunch('C:/gone')).toEqual({ error: 'Folder does not exist.' })
  })

  it('opened() resolves once the open in progress has finished', async () => {
    let finish: (v: { key: string }) => void = () => {}
    vi.mocked(pi.open).mockImplementationOnce(() => new Promise((r) => (finish = r)))
    void st().openSession({ cwd: 'C:/w' })
    let done = false
    void st().opened().then(() => (done = true))
    await Promise.resolve()
    expect(done).toBe(false)
    finish({ key: 'l9' })
    await vi.waitFor(() => expect(done).toBe(true))
    expect(st().sessions.l9).toBeDefined()
  })
})

describe('builtins actions', () => {
  let pi: ReturnType<typeof fakeApi>
  let file = 'C:/old.jsonl'
  beforeEach(() => {
    pi = fakeApi()
    file = 'C:/old.jsonl'
    pi.send = vi.fn(async (_k: SessionKey, cmd: { type: string }) => {
      if (cmd.type === 'get_state') return { ok: true as const, data: { sessionFile: file, isStreaming: false, isCompacting: false } }
      if (cmd.type === 'get_messages') return { ok: true as const, data: { messages: [{ role: 'user', content: `in ${file}`, timestamp: 1 }] } }
      if (cmd.type === 'fork') {
        file = 'C:/fork.jsonl'
        return { ok: true as const, data: { text: 'picked', cancelled: false } }
      }
      if (cmd.type === 'clone') {
        file = 'C:/clone.jsonl'
        return { ok: true as const, data: { cancelled: false } }
      }
      return { ok: true as const, data: {} }
    }) as PiApi['send']
    vi.stubGlobal('window', { pi })
    usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined })
  })
  const sent = (): { type: string }[] => vi.mocked(pi.send).mock.calls.map((c) => c[1])

  it('compact sends customInstructions only when given', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    await usePiStore.getState().compact('k1', '  keep the API notes ')
    await usePiStore.getState().compact('k1')
    expect(sent().filter((c) => c.type === 'compact')).toEqual([
      { type: 'compact', customInstructions: 'keep the API notes' },
      { type: 'compact' }
    ])
  })

  it("fork and clone refresh the session onto Pi's new file with its messages; the old tool runs go", async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    usePiStore.getState().applyEvent('k1', { type: 'tool_execution_start', toolCallId: 't', toolName: 'bash', args: {} })
    const r = await usePiStore.getState().fork('k1', 'e2')
    expect(r).toEqual({ ok: true, data: { text: 'picked', cancelled: false } })
    expect(sent()).toContainEqual({ type: 'fork', entryId: 'e2' })
    let s = usePiStore.getState().sessions.k1
    expect(s.sessionFile).toBe('C:/fork.jsonl')
    expect(s.messages).toEqual([{ role: 'user', content: 'in C:/fork.jsonl', timestamp: 1 }])
    expect(s.tools).toEqual({})

    await usePiStore.getState().clone('k1')
    s = usePiStore.getState().sessions.k1
    expect(s.sessionFile).toBe('C:/clone.jsonl')
    expect(s.messages[0]).toMatchObject({ content: 'in C:/clone.jsonl' })
  })

  it('a cancelled fork leaves the session as it was', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    const before = sent().length
    vi.mocked(pi.send).mockResolvedValueOnce({ ok: true, data: { cancelled: true } })
    expect(await usePiStore.getState().fork('k1', 'e2')).toEqual({ ok: true, data: { cancelled: true } })
    expect(sent().length).toBe(before + 1) // no get_state / get_messages
    expect(usePiStore.getState().sessions.k1.sessionFile).toBe('C:/old.jsonl')
  })

  it('reload closes the Pi and opens a new one on the same file; a session without messages starts afresh', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    expect(await usePiStore.getState().reload('k1')).toBe('k2')
    expect(pi.close).toHaveBeenCalledWith('k1')
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    expect(usePiStore.getState().activeKey).toBe('k2')
    expect(Object.keys(usePiStore.getState().sessions)).toEqual(['k2'])
    expect(usePiStore.getState().sessions.k2.messages).toHaveLength(1)

    usePiStore.setState({ sessions: { k2: { ...usePiStore.getState().sessions.k2, messages: [] } } })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k3' })
    await usePiStore.getState().reload('k2')
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/w', sessionFile: undefined })
  })

  it('reload hands the new key over before the session appears', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    const seen: unknown[] = []
    await usePiStore.getState().reload('k1', (k) => seen.push([k, usePiStore.getState().sessions[k]]))
    expect(seen).toEqual([['k2', undefined]])
  })

  it('reload while another session is opening refuses and closes nothing', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockImplementationOnce(() => new Promise(() => {}))
    void usePiStore.getState().openSession({ cwd: 'C:/x' })
    await expect(usePiStore.getState().reload('k1')).rejects.toThrow('Wait for the other session to open to run /reload')
    expect(pi.close).not.toHaveBeenCalled()
    expect(usePiStore.getState().sessions.k1).toBeDefined()
  })

  it('nothing else starts while reload closes the old Pi; a failed reopen shows the error', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    let closed: () => void = () => {}
    vi.mocked(pi.close).mockImplementationOnce(() => new Promise<void>((r) => (closed = r)))
    vi.mocked(pi.open).mockRejectedValueOnce(new Error('Pi did not answer within 30 s.'))
    const reloading = usePiStore.getState().reload('k1')
    expect(await usePiStore.getState().openSession({ cwd: 'C:/x' })).toBeUndefined() // the slot is taken
    closed()
    expect(await reloading).toBeUndefined()
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    expect(usePiStore.getState()).toMatchObject({ opening: undefined, error: 'Pi did not answer within 30 s.' })
  })
  it('moveSession closes the Pi, points the file at the folder and resumes it there', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    expect(await usePiStore.getState().moveSession('k1', 'C:\\new')).toBe('k2')
    expect(pi.close).toHaveBeenCalledWith('k1')
    expect(pi.moveSession).toHaveBeenCalledWith('C:/old.jsonl', 'C:\\new')
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:\\new', sessionFile: 'C:\\new\\s.jsonl' })
    expect(usePiStore.getState()).toMatchObject({ activeKey: 'k2', opening: undefined })
  })

  it('a move whose old copy could not be recycled says so on the moved session', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.moveSession).mockResolvedValueOnce({ file: 'C:/new/s.jsonl', leftover: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    await usePiStore.getState().moveSession('k1', 'C:/new')
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/new', sessionFile: 'C:/new/s.jsonl' })
    expect(usePiStore.getState().sessions.k2.error).toMatch(/old copy couldn't go to the Recycle Bin.*C:\/old\.jsonl/)
  })

  it('moveSession refuses while a run is going; a failed move reopens the session where it was', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    usePiStore.getState().applyEvent('k1', { type: 'agent_start' })
    await expect(usePiStore.getState().moveSession('k1', 'C:/new')).rejects.toThrow('Stop the run')
    expect(pi.close).not.toHaveBeenCalled()
    usePiStore.getState().applyEvent('k1', { type: 'agent_settled' } as PiEvent)

    vi.mocked(pi.moveSession).mockRejectedValueOnce(new Error('Folder does not exist.'))
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    await usePiStore.getState().moveSession('k1', 'C:/new')
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    expect(usePiStore.getState().sessions.k2.error).toBe("Couldn't move the session: Folder does not exist.")
  })

  it('moveSession refuses while another session is opening, and an empty session just opens anew in the folder', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    vi.mocked(pi.open).mockImplementationOnce(() => new Promise(() => {}))
    void usePiStore.getState().openSession({ cwd: 'C:/x' })
    await expect(usePiStore.getState().moveSession('k1', 'C:/new')).rejects.toThrow('Wait for the other session')
    expect(pi.close).not.toHaveBeenCalled()

    usePiStore.setState({ opening: undefined })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'e1' })
    await usePiStore.getState().openSession({ cwd: 'C:/w' })
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'e2' })
    expect(await usePiStore.getState().moveSession('e1', 'C:/new')).toBe('e2')
    expect(pi.moveSession).not.toHaveBeenCalled()
    expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/new' })
  })

  it('two sessions that settle together both move, one after the other', async () => {
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'a' }).mockResolvedValueOnce({ key: 'b' })
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/a.jsonl' })
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/b.jsonl' })
    const { applyEvent } = usePiStore.getState()
    for (const k of ['a', 'b']) {
      applyEvent(k, { type: 'tool_execution_end', toolCallId: k, toolName: 'move_session', result: { content: [], details: { moveTo: `C:/to-${k}` } }, isError: false } as PiEvent)
    }
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'a2' }).mockResolvedValueOnce({ key: 'b2' })
    applyEvent('a', { type: 'agent_settled' } as PiEvent)
    applyEvent('b', { type: 'agent_settled' } as PiEvent)
    await vi.waitFor(() => expect(usePiStore.getState().sessions.b2).toBeDefined())
    // This suite's get_state reports one file for every session: the folders show both moves ran, in order.
    expect(vi.mocked(pi.moveSession).mock.calls.map(([, cwd]) => cwd)).toEqual(['C:/to-a', 'C:/to-b'])
    expect(usePiStore.getState().sessions.a2).toBeDefined()
  })

  it('a move_session result moves the session once its run ends, and keeps another session in view', async () => {
    await usePiStore.getState().openSession({ cwd: 'C:/w', sessionFile: 'C:/old.jsonl' })
    const { applyEvent } = usePiStore.getState()
    applyEvent('k1', { type: 'agent_start' })
    applyEvent('k1', { type: 'tool_execution_end', toolCallId: 't', toolName: 'move_session', result: { content: [], details: { moveTo: 'C:/new' } }, isError: false } as PiEvent)
    usePiStore.setState({ activeKey: 'other', sessions: { ...usePiStore.getState().sessions, other: { ...usePiStore.getState().sessions.k1, key: 'other' } } })
    expect(pi.moveSession).not.toHaveBeenCalled() // not mid-run
    vi.mocked(pi.open).mockResolvedValueOnce({ key: 'k2' })
    applyEvent('k1', { type: 'agent_end', messages: [] } as PiEvent)
    expect(pi.moveSession).not.toHaveBeenCalled() // queued messages may still run
    applyEvent('k1', { type: 'agent_settled' } as PiEvent)
    await vi.waitFor(() => expect(pi.open).toHaveBeenLastCalledWith({ cwd: 'C:/new', sessionFile: 'C:/new\\s.jsonl' }))
    await vi.waitFor(() => expect(usePiStore.getState().sessions.k2).toBeDefined())
    expect(usePiStore.getState().activeKey).toBe('other')
  })
})
