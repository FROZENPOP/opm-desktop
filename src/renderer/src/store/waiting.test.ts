// What waits in Pi's queue, given back and sent again with its photos. The Pi here has two queues as Pi 1.8.0 has: the
// one it takes from, and the list of texts it tells; between them a message can be in its hands.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExitInfo, PiApi, PiEvent, RpcCommandInput, RpcResult } from '../../../shared/ipc'
import { connectPi, emptySession, onDropped, usePiStore } from '.'
import type { Draft } from '../features/chat/drafts'

type Kind = 'steering' | 'followUp'
interface Message {
  text: string
  photos: string[]
}
const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()
const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

let emit: (e: object) => void
let exit: (info: ExitInfo) => void
let real: Record<Kind, Message[]>
let told: Record<Kind, string[]>
/** Every message command, as Pi got it. */
let got: string[]
/** Commands Pi answers only when told to, or refuses. */
let hold: Record<string, Promise<unknown>>
let refuse: string | undefined
let dropped: Draft[][]

const list = (): void => emit({ type: 'queue_update', steering: [...told.steering], followUp: [...told.followUp] })
const name = ({ text, photos }: Message): string => [text, ...photos].join('+')
const waits = (): string[] => [...real.steering.map((m) => `steer ${name(m)}`), ...real.followUp.map((m) => `follow_up ${name(m)}`)]
/** Pi takes the next one out of its queue, and says nothing of it yet. */
const grab = (kind: Kind = 'steering'): Message => real[kind].shift()!
/** And shows it; `smaller`: with photos that it made smaller, and a line about each. */
const show = (m: Message, smaller?: string): void => {
  const k = (['steering', 'followUp'] as const).find((x) => told[x].includes(m.text))
  if (k) {
    told[k].splice(told[k].indexOf(m.text), 1)
    list()
  }
  const text = smaller ? `${m.text}\n\n${m.photos.map(() => '[Image: original 9000x9000]').join('\n')}` : m.text
  emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, ...m.photos.map((data) => ({ type: 'image', data: smaller ?? data }))] } })
}
const answers = (): void => emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
const turnEnds = (tools = 1): void => emit({ type: 'turn_end', toolResults: Array(tools).fill({}) })

async function answer(cmd: RpcCommandInput): Promise<RpcResult<unknown>> {
  if (cmd.type === 'steer' || cmd.type === 'follow_up') {
    const m = { text: String(cmd.message), photos: ((cmd.images ?? []) as { data: string }[]).map((x) => x.data) }
    got.push(`${cmd.type} ${name(m)}`)
    if (m.text === refuse) return { ok: false, error: 'No.' }
    const k = cmd.type === 'steer' ? 'steering' : 'followUp'
    real[k].push(m)
    told[k].push(m.text)
    list()
    return { ok: true, data: { disposition: 'queued' } }
  }
  if (cmd.type === 'clear_queue') {
    const data = told
    real = { steering: [], followUp: [] }
    told = { steering: [], followUp: [] }
    list()
    return { ok: true, data }
  }
  if (cmd.type === 'get_state' || (cmd.type === 'prompt' && cmd.message === refuse)) return { ok: false, error: 'No.' }
  return { ok: true, data: undefined }
}

const draftOf = (text: string, ...photos: string[]): Draft => ({
  text,
  attachments: photos.map((data, id) => ({ id, kind: 'image', name: `${data}.png`, size: 1, mimeType: 'image/png', data, file: new Blob() }))
})
const send = async (how: 'steer' | 'followUp', d: Draft): Promise<void> => {
  const images = d.attachments.flatMap((a) => (a.kind === 'image' ? [{ type: 'image' as const, data: a.data, mimeType: a.mimeType }] : []))
  expect(await st()[how]('k', d.text, images, d)).toBe(true)
}
/** Another one's, a phone's say: the window sees only its text. */
const fromPhone = (text: string, ...photos: string[]): void => {
  real.steering.push({ text, photos })
  told.steering.push(text)
  list()
}

beforeEach(() => {
  st().dropSession('k')
  real = { steering: [], followUp: [] }
  told = { steering: [], followUp: [] }
  got = []
  hold = {}
  refuse = undefined
  dropped = []
  const pi = {
    send: async (_k: string, cmd: RpcCommandInput) => {
      await Promise.resolve() // never within the call
      const r = await answer(cmd)
      await hold[cmd.type]
      return r
    },
    onEvent: (cb: (k: string, e: PiEvent) => void) => ((emit = (e) => cb('k', e as PiEvent)), () => {}),
    onExit: (cb: (k: string, i: ExitInfo) => void) => ((exit = (i) => cb('k', i)), () => {})
  }
  vi.stubGlobal('window', { pi })
  usePiStore.setState({ sessions: { k: { ...emptySession('k', '/w'), status: 'running' } }, activeKey: 'k' })
  connectPi(pi as unknown as PiApi)
  answers() // Pi is in the middle of an answer
  const off = onDropped((_s, back) => void dropped.push(back))
  return off
})

describe('Stop', () => {
  it('gives every waiting message back with its photos, in order, each once; a phone\'s as its text', async () => {
    const [a, b, c] = [draftOf('look', 'p1', 'p2'), draftOf('', 'p3'), draftOf('later', 'p4')]
    await send('followUp', c)
    await send('steer', a)
    fromPhone('from a phone', 'theirs')
    await send('steer', b)
    expect(await st().abort('k')).toEqual([a, draftOf('from a phone'), b, c])
    expect(await st().abort('k')).toEqual([])
    expect(got).toHaveLength(3) // nothing is sent by itself
  })

  it('leaves out one that Pi had in hand, and shows before it has stopped', async () => {
    const [a, b] = [draftOf('one', 'p1'), draftOf('two', 'p2')]
    await send('steer', a)
    await send('steer', b)
    let stopped = (): void => {}
    hold.abort = new Promise<void>((r) => (stopped = r))
    turnEnds()
    const m = grab()
    const back = st().abort('k')
    await tick()
    expect(waits()).toEqual([])
    show(m)
    stopped()
    expect(await back).toEqual([b])
  })

  it('one that was taken up long before is not given back, nor mixed up with a later one of the same text', async () => {
    const [a, b] = [draftOf('look', 'p1'), draftOf('look', 'p2')]
    await send('steer', a)
    await send('steer', b)
    show(grab())
    answers()
    expect(await st().abort('k')).toEqual([b])
  })

  it('the photos say which one Pi took, where its list strikes the wrong one of two equal texts', async () => {
    const [a, b] = [draftOf('look', 'p1'), draftOf('look', 'p2')]
    await send('followUp', a)
    const m = grab('followUp')
    await send('steer', b) // just before Pi shows the first: it strikes this one off its list
    show(m)
    answers()
    expect(await st().abort('k')).toEqual([b])
  })

  it('a photo that Pi made smaller for the model is still that message', async () => {
    const [a, b] = [draftOf('big', 'p1'), draftOf('two', 'p2')]
    await send('steer', a)
    await send('steer', b)
    turnEnds()
    grab()
    const c = st().abort('k')
    emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'big\n\n[Image: original 9000x9000]' }, { type: 'image', data: 'smaller' }] } })
    expect(await c).toEqual([b])
  })

  it('a run that goes on with a follow-up, whose photo is made smaller: the steering message with the same text is still there', async () => {
    const [a, b] = [draftOf('look', 'p1'), draftOf('look', 'p2')]
    await send('followUp', a)
    emit({ type: 'agent_end', messages: [], willRetry: false })
    const m = grab('followUp')
    emit({ type: 'agent_start' })
    await send('steer', b)
    show(m, 'smaller') // it strikes the other one off its list
    answers()
    expect(st().sessions.k.queue).toEqual({ steering: ['look'], followUp: [] })
    expect(await st().abort('k')).toEqual([b])
  })

  it('a prompt that Pi refuses only after a run has begun: it was the waiting one with the same text that was shown', async () => {
    const [a, b] = [draftOf('look', 'p1'), draftOf('look', 'p2')]
    await send('steer', a)
    await send('steer', b)
    let answered = (): void => {}
    hold.prompt = new Promise<void>((r) => (answered = r))
    refuse = 'look'
    const prompt = st().prompt('k', 'look', [{ type: 'image', data: 'p3', mimeType: 'image/png' }])
    await tick()
    const m = grab()
    emit({ type: 'agent_start' })
    show(m, 'smaller')
    answered()
    expect(await prompt).toBe(false)
    answers()
    expect(await st().abort('k')).toEqual([b])
  })

  it('of two with the same text Pi refuses the first, but only after it has lost the second: each comes back, once', async () => {
    const [a, b] = [draftOf('look', 'p1'), draftOf('look', 'p2')]
    const says = (d: Draft): Promise<boolean> => st().steer('k', d.text, d.attachments.map((x) => ({ type: 'image' as const, data: (x as { data: string }).data, mimeType: 'image/png' })), d)
    let answered = (): void => {}
    hold.steer = new Promise<void>((r) => (answered = r))
    refuse = 'look'
    const first = says(a)
    await tick()
    refuse = undefined
    const second = says(b)
    await tick()
    turnEnds()
    grab()
    emit({ type: 'message_start', message: { role: 'assistant', content: [], stopReason: 'error' } })
    expect(dropped.flat()).toEqual([]) // which one it was isn't known yet
    answered()
    expect(await first).toBe(false) // its box keeps it
    expect(await second).toBe(true)
    expect(dropped).toEqual([[b]])
    expect(st().sessions.k.queue.steering).toEqual([])
  })

  it('what is sent right after it goes to Pi once that has answered the Stop, and waits', async () => {
    await send('steer', draftOf('look', 'p1'))
    let answered = (): void => {}
    hold.clear_queue = new Promise<void>((r) => (answered = r))
    const back = st().abort('k')
    const b = draftOf('look', 'p2')
    const sent = send('steer', b)
    await tick()
    expect(waits()).toEqual([])
    answered()
    await sent
    expect(await back).toEqual([draftOf('look', 'p1')])
    expect(waits()).toEqual(['steer look+p2'])
    expect(st().sessions.k.queue.steering).toEqual(['look'])
  })

  it('a typed skill comes back as it was typed, and a text file as a file', async () => {
    const d: Draft = { text: '/skill:review', attachments: [{ id: 1, kind: 'text', name: 'a.md', size: 1, text: 'x' }] }
    const before = window.pi.send
    window.pi.send = (async (k: string, cmd: RpcCommandInput) => {
      if (cmd.type !== 'steer') return before(k, cmd)
      told.steering.push('the whole skill')
      list()
      return { ok: true, data: { disposition: 'queued' } }
    }) as PiApi['send']
    await send('steer', d)
    expect(await st().abort('k')).toEqual([d])
  })
})

describe('removing one waiting message', () => {
  it('the others wait again with their own photos, in the same order and of the same kind', async () => {
    for (const [how, d] of [['steer', draftOf('a', 'p1')], ['steer', draftOf('b', 'p2')], ['steer', draftOf('c')], ['followUp', draftOf('d', 'p3', 'p4')]] as const) await send(how, d)
    got = []
    expect(await st().removeQueued('k', 'steering', 1, 'b')).toEqual([])
    expect(waits()).toEqual(['steer a+p1', 'steer c', 'follow_up d+p3+p4'])
    expect(got).toHaveLength(3)
    // And still when one more goes, and at a Stop.
    await st().removeQueued('k', 'steering', 1, 'c')
    expect(waits()).toEqual(['steer a+p1', 'follow_up d+p3+p4'])
    expect((await st().abort('k')).map((d) => d.attachments.map((a) => a.name))).toEqual([['p1.png'], ['p3.png', 'p4.png']])
  })

  it.each([0, 1, 2])('of several with the same text, the one that was clicked (%i)', async (index) => {
    for (const p of ['p1', 'p2', 'p3']) await send('steer', draftOf('look', p))
    await st().removeQueued('k', 'steering', index, 'look')
    expect(waits()).toEqual(['p1', 'p2', 'p3'].toSpliced(index, 1).map((p) => `steer look+${p}`))
  })

  it('two clicks at once: both are gone, and the third has its photo', async () => {
    for (const p of ['p1', 'p2', 'p3']) await send('steer', draftOf('look', p))
    await Promise.all([st().removeQueued('k', 'steering', 0, 'look'), st().removeQueued('k', 'steering', 2, 'look')])
    expect(waits()).toEqual(['steer look+p2'])
  })

  it('one that Pi refuses then is back with its photos, and what was behind it', async () => {
    const [a, b, c, d] = [draftOf('a', 'p1'), draftOf('b', 'p2'), draftOf('c', 'p3'), draftOf('d', 'p4')]
    for (const x of [a, b, c, d]) await send('steer', x)
    refuse = 'c'
    expect(await st().removeQueued('k', 'steering', 0, 'a')).toEqual([c, d])
    expect(waits()).toEqual(['steer b+p2'])
  })

  it('while Pi answers, nothing is in its hands: the others are sent again at once', async () => {
    await send('steer', draftOf('a', 'p1'))
    await send('steer', draftOf('b', 'p2'))
    const removed = st().removeQueued('k', 'steering', 0, 'a')
    await tick()
    expect(waits()).toEqual(['steer b+p2'])
    await removed
  })

  it('between two answers: one that Pi had in hand is not sent again, so it is in the conversation once', async () => {
    turnEnds() // with nothing to take: Pi looks once more before the turn starts, and nothing says so
    for (const d of [draftOf('a', 'p1'), draftOf('b', 'p2'), draftOf('c', 'p3')]) await send('steer', d)
    got = []
    const m = grab()
    const removed = st().removeQueued('k', 'steering', 1, 'b')
    await tick(20)
    expect(got).toEqual([])
    emit({ type: 'turn_start' })
    show(m)
    answers()
    expect(await removed).toEqual([])
    expect(got).toEqual(['steer c+p3'])
  })

  it('between two answers with nothing in hand: the wait is short', async () => {
    await send('steer', draftOf('a'))
    await send('steer', draftOf('b'))
    emit({ type: 'turn_start' })
    const from = Date.now()
    await st().removeQueued('k', 'steering', 0, 'a')
    expect(waits()).toEqual(['steer b'])
    expect(Date.now() - from).toBeLessThan(600)
  })

  it('while Pi makes room first (compaction): the next one is in its hands all that time, and the others wait on at once', async () => {
    for (const d of [draftOf('a', 'p1'), draftOf('b', 'p2'), draftOf('c', 'p3')]) await send('steer', d)
    got = []
    turnEnds()
    const m = grab()
    emit({ type: 'compaction_start', reason: 'threshold' })
    await tick(300)
    expect(await st().removeQueued('k', 'steering', 1, 'b')).toEqual([])
    expect(got).toEqual(['steer c+p3'])
    emit({ type: 'compaction_end', reason: 'threshold', willRetry: false })
    emit({ type: 'turn_start' })
    show(m)
    answers()
    expect(dropped).toEqual([])
    expect((await st().abort('k')).map((d) => d.text)).toEqual(['c'])
  })

  describe.each([
    ['the same text', 'look', ['p1', 'p2', 'p3']],
    ['only photos', '', ['p1', 'p2', 'p3']],
    ['the same text and no photos', 'look', []]
  ])('three with %s, the second removed while Pi compacts', (_, text, photos) => {
    /** Until Pi has shown the first, for which it strikes the third off its list. */
    const shownFirst = async (): Promise<Draft[]> => {
      const all = [0, 1, 2].map((i) => draftOf(text, ...photos.slice(i, i + 1)))
      for (const d of all) await send('steer', d)
      turnEnds()
      const m = grab()
      emit({ type: 'compaction_start', reason: 'threshold' })
      expect(await st().removeQueued('k', 'steering', 1, text)).toEqual([])
      emit({ type: 'compaction_end', reason: 'threshold', willRetry: false })
      emit({ type: 'turn_start' })
      show(m)
      answers()
      expect(told.steering).toEqual([])
      expect(waits()).toEqual([`steer ${name({ text, photos: photos.slice(2) })}`])
      expect(st().sessions.k.queue.steering).toEqual([text]) // its chip stays
      expect(dropped).toEqual([])
      return all
    }

    it('and Stop: the third is back, and only that', async () => {
      const [, , third] = await shownFirst()
      expect(await st().abort('k')).toEqual([third])
      expect(await st().abort('k')).toEqual([])
      expect(st().sessions.k.queue.steering).toEqual([])
    })

    it('and ONE Stop: its chip is gone, and a switch gives nothing back again', async () => {
      const [, , third] = await shownFirst()
      expect(await st().abort('k')).toEqual([third])
      expect(st().sessions.k.queue).toEqual({ steering: [], followUp: [] })
      emit({ type: 'agent_settled', aborted: true })
      expect(st().sessions.k.queue).toEqual({ steering: [], followUp: [] })
      st().wentOn('k', '/s/next.jsonl')
      emit({ type: 'agent_start' })
      expect(dropped).toEqual([])
    })

    it('and Pi takes up the third: nothing is left, and nothing comes back', async () => {
      await shownFirst()
      turnEnds()
      show(grab())
      answers()
      expect(st().sessions.k.queue.steering).toEqual([])
      emit({ type: 'agent_settled' })
      expect(await st().abort('k')).toEqual([])
      expect(dropped).toEqual([])
    })

    it('and one more is sent: the chips are in order, and the X on the third takes that one', async () => {
      await shownFirst()
      await send('steer', draftOf('more', 'p4'))
      expect(st().sessions.k.queue.steering).toEqual([text, 'more'])
      expect(await st().removeQueued('k', 'steering', 0, text)).toEqual([])
      expect(waits()).toEqual(['steer more+p4'])
      expect(await st().abort('k')).toEqual([draftOf('more', 'p4')])
    })

    it('and once more, with a fourth: again the one in hand is known', async () => {
      const [, , third] = await shownFirst()
      const [fourth, fifth] = [draftOf(text, ...photos.slice(0, 1).map(() => 'p4')), draftOf(text, ...photos.slice(0, 1).map(() => 'p5'))]
      await send('steer', fourth)
      await send('steer', fifth)
      got = []
      turnEnds()
      const m = grab()
      emit({ type: 'compaction_start', reason: 'threshold' })
      await st().removeQueued('k', 'steering', 1, text)
      expect(m.photos).toEqual(third.attachments.map((a) => (a as { data: string }).data))
      expect(got).toEqual([`steer ${name({ text, photos: photos.length ? ['p5'] : [] })}`]) // not the third again
      emit({ type: 'turn_start' })
      show(m)
      answers()
      expect(await st().abort('k')).toEqual([fifth])
      expect(dropped).toEqual([])
    })

    it('but it was the first that was clicked, which is in hand: it comes, and the others wait on', async () => {
      const all = [0, 1, 2].map((i) => draftOf(text, ...photos.slice(i, i + 1)))
      for (const d of all) await send('steer', d)
      turnEnds()
      const m = grab()
      emit({ type: 'compaction_start', reason: 'threshold' })
      await st().removeQueued('k', 'steering', 0, text)
      emit({ type: 'turn_start' })
      show(m)
      answers()
      expect(st().sessions.k.queue.steering).toEqual([text, text])
      expect(await st().abort('k')).toEqual(all.slice(1))
      expect(dropped).toEqual([])
    })

    it('and Pi ends: the third is back', async () => {
      const [, , third] = await shownFirst()
      exit({ code: 1, stderrTail: 'boom' })
      expect(dropped).toEqual([[third]])
    })
  })

  it('four with a large photo each, the second removed while Pi compacts: Stop gives back the one that Pi has not shown', async () => {
    const all = ['p1', 'p2', 'p3', 'p4'].map((p) => draftOf('', p))
    for (const d of all) await send('steer', d)
    turnEnds()
    const first = grab()
    emit({ type: 'compaction_start', reason: 'threshold' })
    expect(await st().removeQueued('k', 'steering', 1, '')).toEqual([])
    emit({ type: 'compaction_end', reason: 'threshold', willRetry: false })
    emit({ type: 'turn_start' })
    show(first, 'smaller 1') // it strikes the third off its list
    answers()
    turnEnds()
    const third = grab()
    expect(third.photos).toEqual(['p3'])
    show(third, 'smaller 3') // and now the fourth
    answers()
    expect(waits()).toEqual(['steer +p4'])
    expect(st().sessions.k.queue.steering).toEqual([''])
    expect(await st().abort('k')).toEqual([all[3]])
    expect(st().sessions.k.queue.steering).toEqual([])
    expect(dropped).toEqual([])
  })

  it('and when the run ends before Pi shows that one, it is given back', async () => {
    const a = draftOf('a', 'p1')
    for (const d of [a, draftOf('b', 'p2')]) await send('steer', d)
    turnEnds()
    grab()
    emit({ type: 'compaction_start', reason: 'threshold' })
    await st().removeQueued('k', 'steering', 1, 'b')
    expect(got.filter((x) => x === 'steer a+p1')).toHaveLength(1)
    emit({ type: 'agent_end', messages: [], willRetry: false })
    emit({ type: 'agent_settled' })
    expect(dropped).toEqual([[a]])
  })

  it('Stop in the middle of it: all others are back once, and nothing goes to Pi after it', async () => {
    const [a, b, c] = [draftOf('a', 'p1'), draftOf('b', 'p2'), draftOf('c', 'p3')]
    turnEnds()
    for (const d of [a, b, c]) await send('steer', d)
    got = []
    const removed = st().removeQueued('k', 'steering', 0, 'a')
    await tick(5)
    const back = [...(await st().abort('k')), ...(await removed)]
    expect(back).toEqual([b, c])
    expect(got).toEqual([])
    expect(waits()).toEqual([])
  })
})

describe('Pi ends', () => {
  it('what this window had waiting is given back, and a phone\'s stays as it was', async () => {
    const a = draftOf('a', 'p1')
    await send('steer', a)
    fromPhone('theirs')
    exit({ code: 1, stderrTail: 'boom' })
    expect(dropped).toEqual([[a]])
    expect(st().sessions.k.queue).toEqual({ steering: ['theirs'], followUp: [] })
  })
})

describe('a message held back here', () => {
  it.each(['clone', 'fork'] as const)('for a %s that Pi never answers: Stop ends the wait, and sends nothing to Pi', async (what) => {
    usePiStore.setState({ sessions: { k: emptySession('k', '/w') } })
    hold[what] = new Promise(() => {})
    void (what === 'clone' ? st().clone('k') : st().fork('k', 'e'))
    const sent = st().prompt('k', 'hello')
    await tick()
    expect(st().sessions.k.holding).toBe(true)
    const spy = vi.spyOn(window.pi, 'send')
    expect(await st().abort('k')).toEqual([])
    expect(await sent).toBe(false)
    expect(st().sessions.k.holding).toBeUndefined()
    expect(st().sessions.k.error).toBeUndefined()
    expect(spy).not.toHaveBeenCalled()
  })
})
