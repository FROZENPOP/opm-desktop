// @vitest-environment jsdom
// Fork, Clone and extension commands start Pi's extensions again, which puts the permission level back to the
// extension's own default. The fake Pi here does that; no message may run before the app's level is back.
import { beforeEach, describe, expect, it } from 'vitest'
import type { PiApi, RpcCommandInput, RpcResult } from '../../../shared/ipc'
import { usePiStore } from '.'

type Answer = RpcResult<unknown>
const ok = (data: unknown): Answer => ({ ok: true, data })

/** Pi's side: the level its extension holds, and what the model was given at which level. */
let level: string
let ran: [string, string][]
let hold: Partial<Record<string, Promise<void>>>
let refuse: Answer | undefined
let sent: RpcCommandInput[]

beforeEach(async () => {
  level = 'ask'
  ran = []
  hold = {}
  refuse = undefined
  sent = []
  localStorage.setItem('opm.permissionLevel', 'read-only')
  const send = async (_key: string, cmd: RpcCommandInput): Promise<Answer> => {
    sent.push(cmd)
    const message = typeof cmd.message === 'string' ? cmd.message : ''
    const set = /^\/opm-permissions (\S+)$/.exec(message)?.[1]
    if (cmd.type === 'fork' || cmd.type === 'clone' || message === '/reload-me') {
      level = 'ask' // at once: the answer comes later
      await hold[cmd.type]
      return ok(cmd.type === 'prompt' ? { disposition: 'handled' } : { text: 'picked', cancelled: false })
    }
    if (set) {
      await hold.level
      if (refuse) return refuse
      level = set
      return ok({ disposition: 'handled' })
    }
    if (['prompt', 'steer', 'follow_up'].includes(cmd.type)) {
      ran.push([message, level])
      return ok({ disposition: 'started' })
    }
    return ok(cmd.type === 'get_messages' ? { messages: [] } : { sessionFile: '/s.jsonl' })
  }
  window.pi = { open: async () => ({ key: 'k' }), close: async () => {}, send } as unknown as PiApi
  usePiStore.setState({ sessions: {}, activeKey: undefined, error: undefined, opening: undefined })
  await usePiStore.getState().closeSession('k')
  await usePiStore.getState().openSession({ cwd: '/w', sessionFile: '/s.jsonl' })
  level = 'read-only' // the host sent it when the session opened
  sent = []
})
const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()
const later = (): { wait: Promise<void>; go: () => void } => {
  let go = (): void => {}
  const wait = new Promise<void>((r) => (go = r))
  return { wait, go }
}
const levels = (): unknown[] => sent.flatMap((c) => (String(c.message).startsWith('/opm-permissions') ? [c.message] : []))

describe('the permission level after Pi starts its extensions again', () => {
  it.each([
    ['fork', () => st().fork('k', 'e1')],
    ['clone', () => st().clone('k')]
  ])('%s: the saved level is back before it resolves', async (_, run) => {
    expect((await run()).ok).toBe(true)
    expect(levels()).toEqual(['/opm-permissions read-only'])
    expect(level).toBe('read-only')
    await st().prompt('k', 'delete it')
    expect(ran).toEqual([['delete it', 'read-only']])
  })

  it.each(['prompt', 'steer', 'followUp'] as const)('a %s sent while the fork is under way waits for the level', async (how) => {
    const fork = later()
    const applied = later()
    hold = { fork: fork.wait, level: applied.wait }
    const forking = st().fork('k', 'e1')
    const sending = st()[how]('k', 'delete it')
    await new Promise((r) => setTimeout(r))
    expect(ran).toEqual([])
    fork.go()
    await new Promise((r) => setTimeout(r))
    expect(levels()).toHaveLength(1)
    expect(ran).toEqual([]) // the level is on its way, not in yet
    applied.go()
    await forking
    expect(await sending).toBe(true)
    expect(ran).toEqual([['delete it', 'read-only']])
  })

  it('uses the level saved by then, not the one from before the fork', async () => {
    const fork = later()
    hold = { fork: fork.wait }
    const forking = st().fork('k', 'e1')
    localStorage.setItem('opm.permissionLevel', 'auto-edit')
    fork.go()
    await forking
    expect(level).toBe('auto-edit')
  })

  it.each([
    ['an error', { ok: false, error: 'Pi is busy' } as Answer, 'Pi is busy'],
    ['a Pi without the command', ok({ disposition: 'started' }), "Pi doesn't know the permissions command"]
  ])('%s: the session says so and sends nothing until it takes the level', async (_, answer, why) => {
    refuse = answer
    await st().clone('k')
    expect(st().sessions.k.error).toContain(`didn't take the permission level "read-only"`)
    expect(st().sessions.k.error).toContain(why)
    expect(await st().prompt('k', 'delete it')).toBe(false)
    expect(st().sessions.k.error).toContain(why) // still there: prompt clears older errors
    expect(ran).toEqual([])
    refuse = undefined
    expect(await st().prompt('k', 'delete it')).toBe(true)
    expect(ran).toEqual([['delete it', 'read-only']])
    expect(st().sessions.k.error).toBeUndefined()
  })

  it('a failed fork keeps its own error and still gets the level back; a cancelled one changes nothing', async () => {
    const send = window.pi.send
    window.pi.send = (async (key: string, cmd: RpcCommandInput) =>
      cmd.type === 'fork' ? { ok: false, error: 'Entry not found' } : cmd.type === 'clone' ? ok({ cancelled: true }) : send(key, cmd)) as PiApi['send']
    refuse = { ok: false, error: 'no' }
    expect((await st().fork('k', 'e1')).ok).toBe(false)
    expect(st().sessions.k.error).toBe('Entry not found')
    refuse = undefined
    await st().prompt('k', 'go on')
    expect(ran).toEqual([['go on', 'read-only']])
    sent = []
    await st().clone('k')
    expect(sent).toEqual([])
  })

  it('an extension command, which can reload or fork Pi without a sign, gets the level back too', async () => {
    expect(await st().prompt('k', '/reload-me')).toBe(true)
    expect(level).toBe('read-only')
    await st().prompt('k', 'delete it')
    expect(ran).toEqual([['delete it', 'read-only']])
    expect(levels()).toHaveLength(1) // not before every message
  })
})
