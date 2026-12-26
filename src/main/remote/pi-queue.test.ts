// The account of Pi's queue against a model of Pi: random runs, with every step where something else can come between.
// The model follows Pi 1.8.0 (agent-loop.js runLoop, agent.js continue, agent-session.js _handleAgentEvent, _queueSteer,
// clearQueue and _startRun) and knows of each message where it is. The account gets only what Pi writes, later.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiEvent, RpcCommandInput, RpcResult } from '../../shared/ipc'
import { PiQueue, type LastWord } from './pi-queue'

/** mulberry32: the same seed gives the same run. */
function random(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Tag {
  name: string
  word?: LastWord
  copies: number
  unsure?: boolean
}
interface Msg {
  text: string
  photos: string[]
  tag?: Tag
  where: 'sent' | 'queue' | 'flight' | 'taken' | 'gone'
  /** Taken out of Pi's queue and lost when the run failed; Pi still lists its text. */
  lost?: boolean
}
type Cmd = RpcCommandInput & { images?: { type: string; data: string }[] }
const big = (photo: string): boolean => photo.startsWith('big')

class ModelPi {
  out: (() => void)[] = []
  steering: Msg[] = []
  followUp: Msg[] = []
  list: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] }
  run?: Generator<void, void>
  /** A prompt Pi has not answered. */
  starting?: { cmd: Cmd; m: Msg }
  aborted = false
  idle: (() => void)[] = []
  /** What each clear_queue took out of the real queue, or found lost. */
  out4 = new Map<Cmd, Msg[]>()
  dead = false
  file = 0
  constructor(
    private rnd: () => number,
    private all: boolean,
    private fails: number,
    private to: { event(e: PiEvent): void; answer(cmd: Cmd, r: RpcResult<unknown>): void }
  ) {}
  emit(e: PiEvent): void {
    this.out.push(() => this.to.event(e))
  }
  answer(cmd: Cmd, r: RpcResult<unknown>): void {
    this.out.push(() => this.to.answer(cmd, r))
  }
  private told(): void {
    this.emit({ type: 'queue_update', steering: [...this.list.steering], followUp: [...this.list.followUp] })
  }
  private drain(k: 'steering' | 'followUp'): Msg[] {
    const got = this.all ? this[k].splice(0) : this[k].splice(0, 1)
    for (const m of got) m.where = 'flight'
    return got
  }
  private *show(m: Msg): Generator<void, void> {
    for (const k of ['steering', 'followUp'] as const) {
      const i = this.list[k].indexOf(m.text)
      if (i < 0) continue
      this.list[k].splice(i, 1)
      this.told()
      break
    }
    yield
    const notes = m.photos.filter(big).map((p) => `[Image: original ${p}]`)
    const text = notes.length ? `${m.text}\n\n${notes.join('\n')}` : m.text
    m.where = 'taken'
    this.emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, ...m.photos.map((p) => ({ type: 'image', data: big(p) ? `small ${p}` : p }))] } })
    yield
  }
  private *loop(first: Msg[], skip: boolean): Generator<void, void> {
    this.emit({ type: 'agent_start' })
    yield
    for (const m of first) yield* this.show(m)
    let pending = skip ? [] : this.drain('steering')
    let turned = false
    for (;;) {
      let more = true
      while (more || pending.length) {
        if (turned) {
          yield
          yield
          if (this.rnd() < this.fails) {
            for (const m of pending) Object.assign(m, { where: 'gone', lost: true })
            this.emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
            this.emit({ type: 'turn_end' })
            this.emit({ type: 'agent_end' })
            return
          }
          if (!pending.length) pending = this.drain('steering')
          this.emit({ type: 'turn_start' })
          yield
        }
        for (const m of pending) yield* this.show(m)
        yield
        this.emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
        for (let i = this.rnd() * 6; i > 0; i--) yield
        more = !this.aborted && this.rnd() < 0.4
        for (let i = more ? this.rnd() * 4 : 0; i > 0; i--) yield
        this.emit({ type: 'turn_end' })
        yield
        turned = true
        if (this.aborted) return this.emit({ type: 'agent_end' })
        pending = this.drain('steering')
      }
      pending = this.drain('followUp')
      if (!pending.length) break
    }
    this.emit({ type: 'agent_end' })
    yield
  }
  private *start(cmd: Cmd, m: Msg): Generator<void, void> {
    yield
    this.starting = undefined
    this.answer(cmd, { ok: true, data: { disposition: 'started' } })
    m.where = 'flight'
    yield* this.loop([m], false)
    while (!this.aborted && this.steering.length + this.followUp.length) {
      const steering = this.steering.length > 0
      yield* this.loop(this.drain(steering ? 'steering' : 'followUp'), steering)
    }
    this.emit({ type: 'agent_settled', aborted: this.aborted })
  }
  step(): void {
    if (!this.run?.next().done) return
    this.run = undefined
    for (const f of this.idle.splice(0)) f()
  }
  /** Several that came in one piece: Pi starts all of them before a steer or a follow-up gets into the queue. */
  take(cmds: { cmd: Cmd; m?: Msg }[]): void {
    const later: (() => void)[] = []
    for (const { cmd, m } of cmds) {
      if (cmd.type === 'clear_queue') {
        const gone = [...this.steering.splice(0), ...this.followUp.splice(0)]
        for (const x of gone) x.where = 'gone'
        this.out4.set(cmd, gone)
        const data = this.list
        this.list = { steering: [], followUp: [] }
        this.told()
        this.answer(cmd, { ok: true, data })
      } else if (cmd.type === 'abort') {
        if (this.run) this.aborted = true
        const done = (): void => this.answer(cmd, { ok: true, data: undefined })
        if (this.run) this.idle.push(done)
        else done()
      } else if (cmd.type === 'fork') {
        if (this.starting) {
          this.starting.m.where = 'gone'
          this.answer(this.starting.cmd, { ok: false, error: 'The session ended.' })
        }
        this.starting = undefined
        this.run = undefined
        for (const f of this.idle.splice(0)) f()
        this.leave()
        this.file++
        this.answer(cmd, { ok: true, data: { cancelled: false } })
      } else if (cmd.type === 'get_state') this.answer(cmd, { ok: true, data: { sessionFile: `f${this.file}`, pendingMessageCount: this.list.steering.length + this.list.followUp.length } })
      else if (cmd.message === '/ask') this.dialogs.push(cmd)
      else if (m) later.push(() => this.message(cmd, m))
    }
    for (const f of later) f()
  }
  private message(cmd: Cmd, m: Msg): void {
    if (cmd.type === 'prompt') {
      if (this.run) {
        m.where = 'gone'
        return this.answer(cmd, { ok: false, error: 'Agent is already processing.' })
      }
      this.aborted = false
      this.starting = { cmd, m }
      this.run = this.start(cmd, m)
      return
    }
    const k = cmd.type === 'steer' ? 'steering' : 'followUp'
    this.list[k].push(m.text)
    this.told()
    this[k].push(m)
    m.where = 'queue'
    this.answer(cmd, { ok: true, data: { disposition: 'queued' } })
  }
  messages = new Set<Msg>()
  /** Commands of an extension that wait for the owner's answer to a dialog. */
  dialogs: Cmd[] = []
  leave(): void {
    for (const m of this.messages) if (m.where === 'queue' || m.where === 'flight') m.where = 'gone'
    this.steering = []
    this.followUp = []
    this.list = { steering: [], followUp: [] }
  }
}

interface Result {
  keys: number
  unknown: number
  /** Of those, with no message of the same text about and none that Pi lost. */
  needless: number
  /** Texts a stop gave back although Pi took their message. */
  twice: number
  wrong: string[]
}

/** One random run. `same`: how often texts are the same. `fails`: how often Pi loses what it was taking up. */
function play(seed: number, fails = 0): Result {
  const rnd = random(seed)
  const pick = <X>(xs: readonly X[]): X => xs[Math.floor(rnd() * xs.length)]
  const result: Result = { keys: 0, unknown: 0, needless: 0, twice: 0, wrong: [] }
  const tags: Tag[] = []
  const sent: Msg[] = []
  const answers = new Map<Cmd, (r: RpcResult<unknown>) => void>()
  const line: { cmd: Cmd; m?: Msg }[] = []
  let copied: Tag | undefined
  const queue = new PiQueue<Tag>({
    ended: (t, word) => {
      // As message-keys.ts does it.
      if (t.word) return
      t.copies--
      if (word === 'unknown') t.unsure = true
      if (word === 'taken') t.word = word
      else if (!t.copies) t.word = t.unsure ? 'unknown' : 'returned'
    },
    again: (t) => {
      t.copies++
      copied = t
    }
  })
  const pi = new ModelPi(rnd, rnd() < 0.15, fails, {
    event: (e) => queue.event(e),
    answer: (cmd, r) => {
      queue.answered(cmd, r)
      answers.get(cmd)?.(r)
    }
  })
  pi.messages = new Set()
  const texts = rnd() < 0.5 ? ['', 'a'] : ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g']
  const write = (cmd: Cmd, m?: Msg, then?: (r: RpcResult<unknown>) => void): void => {
    if (m) {
      sent.push(m)
      pi.messages.add(m)
    }
    if (then) answers.set(cmd, then)
    queue.wrote(cmd, m?.tag)
    line.push({ cmd, m })
  }
  const message = (type: string, m: Msg): Cmd => ({ type, message: m.text, ...(m.photos.length ? { images: m.photos.map((data) => ({ type: 'image', data })) } : {}) })
  const say = (phone?: string): void => {
    const text = pick(texts)
    const photos = text === '' || rnd() < 0.3 ? [pick(['p1', 'p2', 'big1', 'big2'])] : []
    if (photos.length && rnd() < 0.2) photos.push(pick(['p1', 'big1']))
    const tag = phone === undefined ? undefined : { name: `${phone}${tags.length}`, copies: 1 }
    if (tag) tags.push(tag)
    const m: Msg = { text, photos, tag, where: 'sent' }
    const cmd = message(rnd() < 0.25 ? 'prompt' : pick(['steer', 'steer', 'follow_up']), m)
    if (!tag) {
      // The same text from the window, right after it cleared the queue: that is how it sends a message again.
      copied = undefined
      queue.fromWindow(cmd)
      m.tag = copied
    }
    write(cmd, m)
  }
  let busy = false
  /** Not while Pi has died or a stop runs: one actor at a time may clear. */
  const phoneStops = (): void => {
    busy = true
    const clear: Cmd = { type: 'clear_queue' }
    write(clear, undefined, (r) => {
      const d = (r.ok ? r.data : {}) as { steering?: string[]; followUp?: string[] }
      write({ type: 'abort' }, undefined, () => {
        busy = false
        const back = queue.handedBack(clear, [...(d.steering ?? []), ...(d.followUp ?? [])])
        if (!back) {
          if (!sent.some((m) => m.lost)) result.wrong.push('the texts do not fit the account')
          return
        }
        if (sent.some((m) => m.lost)) return
        const real = pi.out4.get(clear)!.map((m) => m.text)
        const got = back.map((m) => m.text)
        const more = [...got]
        for (const t of real) {
          const at = more.indexOf(t)
          if (at < 0) result.wrong.push(`${JSON.stringify(got)} came back, and Pi let go of ${JSON.stringify(real)}`)
          else more.splice(at, 1)
        }
        for (const t of more) if (sent.filter((m) => m.text === t).length < 2) result.wrong.push(`${JSON.stringify(t)} came back, and Pi has it`)
        result.twice += more.length
        for (const b of back) if (b.tag && !b.tag.word) result.wrong.push(`${b.tag.name} came back without a last word`)
      })
    })
  }
  /** What the window does next, at once or in its own time: also after the account stopped waiting for it. */
  const soon: (() => void)[] = []
  const next = (f: () => void): void => (rnd() < 0.5 ? f() : void soon.push(f))
  const windowClears = (stop: boolean): void => {
    busy = true
    const clear: Cmd = { type: 'clear_queue' }
    queue.fromWindow(clear)
    write(clear, undefined, (r) => {
      const d = (r.ok ? r.data : {}) as { steering: string[]; followUp: string[] }
      if (stop) {
        return next(() => {
          const abort: Cmd = { type: 'abort' }
          queue.fromWindow(abort)
          write(abort, undefined, () => (busy = false))
        })
      }
      // As the window's store does it: the first with that text goes, the others are sent again, one after the other.
      const rest = [...d.steering.map((text) => ({ type: 'steer', text })), ...d.followUp.map((text) => ({ type: 'follow_up', text }))]
      const gone = rest.length ? pick(rest) : undefined
      if (gone) rest.splice(rest.findIndex((x) => x.type === gone.type && x.text === gone.text), 1)
      const again = (): void => {
        const x = rest.shift()
        if (!x) return void (busy = false)
        const cmd: Cmd = { type: x.type, message: x.text }
        copied = undefined
        queue.fromWindow(cmd)
        // Whose copy it is, by the account's own word; what became of the copy is the model's.
        write(cmd, { text: x.text, photos: [], tag: copied, where: 'sent' }, () => next(again))
      }
      next(again)
    })
  }
  const deliver = (n: number): void => {
    for (const f of pi.out.splice(0, n)) f()
  }
  const settleAll = (): void => {
    for (let i = 0; i < 3000 && (line.length || pi.out.length || pi.run || soon.length); i++) {
      for (const f of soon.splice(0)) f()
      pi.take(line.splice(0))
      pi.step()
      deliver(Infinity)
    }
    vi.advanceTimersByTime(2000)
  }
  write({ type: 'get_state' })
  for (let i = 0; i < 60 + rnd() * 120; i++) {
    const x = rnd()
    if (x < 0.3) pi.step()
    else if (x < 0.6) deliver(Math.ceil(rnd() * 4))
    else if (x < 0.75) pi.take(line.splice(0, rnd() < 0.8 ? 1 : line.length))
    else if (x < 0.9) {
      const by = pick(['A', 'A', 'B', undefined])
      if (by === undefined ? !busy : !queue.removing) say(by)
    } else if (x < 0.93 && !busy && !queue.removing) phoneStops()
    else if (x < 0.95 && !busy && !queue.removing) windowClears(rnd() < 0.5)
    else if (x < 0.952 && !busy && !queue.removing) write({ type: 'fork' })
    else if (x < 0.955) write({ type: 'get_state' })
    else if (x < 0.965) write({ type: 'prompt', message: '/ask' })
    else if (x < 0.97) for (const cmd of pi.dialogs.splice(0)) pi.answer(cmd, { ok: true, data: { disposition: 'handled' } })
    else if (x < 0.985) soon.shift()?.()
    else vi.advanceTimersByTime(pick([10, 400, 900, 1100]))
  }
  // A dialog may stay open for ever; every last word comes all the same.
  settleAll()
  const exits = rnd() < 0.3
  if (exits) {
    pi.leave()
    queue.end()
  }
  const lost = sent.some((m) => m.lost)
  for (const t of tags) {
    result.keys++
    const its = sent.filter((m) => m.tag === t)
    const truth = its.some((m) => m.where === 'taken') ? 'taken' : its.some((m) => m.where === 'queue') ? undefined : 'returned'
    const twin = sent.some((m) => m.tag !== t && its.some((x) => x.text === m.text))
    if (t.word === 'unknown' || (t.word === undefined && truth !== undefined && twin)) {
      result.unknown++
      if (!lost && !twin) result.needless++
    } else if (t.word !== truth && !(lost && t.word === undefined)) result.wrong.push(`${t.name} ${JSON.stringify(its.map((m) => [m.text, m.photos, m.where]))}: said ${t.word ?? 'waiting'}, and it is ${truth ?? 'waiting'}`)
  }
  return result
}

describe('against a model of Pi', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const from = Number(process.env.OPM_QUEUE_SEED ?? 1)
  const runs = Number(process.env.OPM_QUEUE_RUNS ?? 3000)

  it.each([
    ['as Pi works', 0],
    ['when runs also fail just as Pi takes a message up', 0.05]
  ])('%s: every last word is true, and hardly any is unknown', (_what, fails) => {
    let [keys, unknown, needless, twice] = [0, 0, 0, 0]
    for (let seed = from; seed < from + runs; seed++) {
      const r = play(seed, fails)
      expect(r.wrong, `seed ${seed}`).toEqual([])
      keys += r.keys
      unknown += r.unknown
      needless += r.needless
      twice += r.twice
    }
    if (process.env.OPM_QUEUE_RUNS) process.stdout.write(`${runs} runs, ${keys} messages with a key, ${unknown} unknown, ${needless} of them with no other of its text; ${twice} texts back twice\n`)
    expect(needless).toBe(0)
    expect(twice / keys).toBeLessThan(0.003)
    expect(unknown / keys).toBeLessThan(fails ? 0.02 : 0.006)
  }, 60_000)
})

describe("the window's removal of one message", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const ok = (data?: unknown): RpcResult<unknown> => ({ ok: true, data })
  /** 'one', 'two' and 'three' wait, and the window has cleared them. */
  const cleared = (): { q: PiQueue<{ n: string }>; words: Record<string, LastWord>; copies: string[]; list(steering: string[]): void; resend(message: string): RpcCommandInput } => {
    const words: Record<string, LastWord> = {}
    const copies: string[] = []
    const q = new PiQueue<{ n: string }>({ ended: ({ n }, w) => (words[n] = w), again: ({ n }) => copies.push(n) })
    const list = (steering: string[]): void => q.event({ type: 'queue_update', steering, followUp: [] })
    const texts = ['one', 'two', 'three']
    for (const [i, message] of texts.entries()) {
      const cmd = { type: 'steer', message }
      q.wrote(cmd, { n: message })
      list(texts.slice(0, i + 1))
      q.answered(cmd, ok({ disposition: 'queued' }))
    }
    const clear = { type: 'clear_queue' }
    q.fromWindow(clear)
    q.wrote(clear)
    vi.advanceTimersByTime(60_000) // Pi is slow, and the window can't go on before it answers
    expect(q.removing).toBeDefined()
    list([])
    q.answered(clear, ok({ steering: texts, followUp: [] }))
    return {
      q,
      words,
      copies,
      list,
      resend(message) {
        const cmd = { type: 'steer', message }
        q.fromWindow(cmd)
        q.wrote(cmd)
        return cmd
      }
    }
  }

  it("is over a second after Pi's answer, whatever else goes to Pi or waits for an answer", () => {
    const { q, words } = cleared()
    q.wrote({ type: 'prompt', message: '/ask' }) // a dialog stays open
    for (let ms = 0; ms < 900; ms += 300) {
      vi.advanceTimersByTime(300)
      const cmd = { type: 'get_available_models' }
      q.wrote(cmd)
      q.answered(cmd, ok())
    }
    expect([words, q.removing !== undefined]).toEqual([{}, true])
    vi.advanceTimersByTime(100)
    expect([words, q.removing]).toEqual([{ one: 'returned', two: 'returned', three: 'returned' }, undefined])
  })

  it("goes on while Pi takes the window's messages again, for three seconds at most; one sent again later is a new message of the window's", () => {
    const { q, words, copies, list, resend } = cleared()
    vi.advanceTimersByTime(900)
    const two = resend('two')
    vi.advanceTimersByTime(1900)
    list(['two'])
    q.answered(two, ok({ disposition: 'queued' }))
    // The word on the first copy of 'two'; the other has none yet.
    expect([copies, words, q.removing !== undefined]).toEqual([['two'], { one: 'returned', two: 'returned' }, true])
    vi.advanceTimersByTime(200)
    expect([words, q.removing]).toEqual([{ one: 'returned', two: 'returned', three: 'returned' }, undefined])
    const three = resend('three')
    list(['two', 'three'])
    q.answered(three, ok({ disposition: 'queued' }))
    q.event({ type: 'message_start', message: { role: 'user', content: 'two' } })
    q.event({ type: 'message_start', message: { role: 'user', content: 'three' } })
    expect([copies, words]).toEqual([['two'], { one: 'returned', two: 'taken', three: 'returned' }])
    expect(q.empty).toBe(true)
  })
})

describe('what the model leaves out', () => {
  const photo = (data: string): { type: string; data: string } => ({ type: 'image', data })
  const start = (): { q: PiQueue<{ n: string }>; words: Record<string, LastWord>; put(n: string, type: string, message: string, now?: { text?: string; images?: object[]; list?: string[] }): void; show(text: string, ...images: string[]): void } => {
    const words: Record<string, LastWord> = {}
    const q = new PiQueue<{ n: string }>({ ended: ({ n }, w) => (words[n] = w), again: () => {} })
    const list: Record<string, string[]> = { steer: [], follow_up: [] }
    return {
      q,
      words,
      put(n, type, message, { text = message, images, list: whole } = {}) {
        const cmd = { type, message, ...(images ? { images } : {}) }
        q.wrote(cmd, { n })
        list[type] = whole ?? [...list[type], text]
        q.event({ type: 'queue_update', steering: list.steer, followUp: list.follow_up })
        q.answered(cmd, { ok: true, data: { disposition: 'queued' } })
      },
      show: (text, ...images) => q.event({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, ...images.map(photo)] } })
    }
  }

  it('a move that no command shows: what waited is returned, and what came since goes on', () => {
    for (const how of ['get_state', 'the list']) {
      const { q, words, put, show } = start()
      q.answered({ type: 'get_state' }, { ok: true, data: { sessionFile: 'one', pendingMessageCount: 0 } })
      put('old', 'steer', 'a')
      put('new', 'steer', 'a', how === 'get_state' ? {} : { list: ['a'] })
      if (how === 'get_state') q.answered({ type: 'get_state' }, { ok: true, data: { sessionFile: 'two', pendingMessageCount: 1 } })
      expect(words, how).toEqual({ old: 'returned' })
      show('a')
      expect(words, how).toEqual({ old: 'returned', new: 'taken' })
    }
  })

  it('an answer read ahead of earlier events is no move', () => {
    const { q, words, put } = start()
    q.answered({ type: 'get_state' }, { ok: true, data: { sessionFile: 'one' } })
    put('a', 'steer', 'a')
    q.answered({ type: 'get_state' }, { ok: true, data: { sessionFile: 'two', pendingMessageCount: 0 } }, true)
    expect(words).toEqual({})
  })

  it("an extension's messages: one of its own changes nothing, one it dealt with is taken, and one it changed is followed under its new text", () => {
    const { q, words, put, show } = start()
    put('mine', 'steer', 'a', { text: 'a, politely' })
    show('something else')
    expect(words).toEqual({})
    show('a, politely')
    expect(words).toEqual({ mine: 'taken' })
    const cmd = { type: 'steer', message: 'b' }
    q.wrote(cmd, { n: 'dealt' })
    q.answered(cmd, { ok: true, data: { disposition: 'handled' } })
    expect(words).toEqual({ mine: 'taken', dealt: 'taken' })
  })

  it('photos tell messages of the same text apart: by their number, and by themselves when Pi passed them on as they are', () => {
    const { q, words, put, show } = start()
    q.event({ type: 'turn_end' })
    put('two', 'follow_up', '', { images: [photo('x'), photo('y')] })
    put('one', 'steer', '', { images: [photo('z')] })
    show('', 'x', 'y') // Pi had taken it before the other came
    expect(words).toEqual({ two: 'taken' })
    put('same', 'follow_up', '', { images: [photo('w')] })
    show('', 'w')
    expect(words).toEqual({ two: 'taken', same: 'taken' })
    // One photo left out of three, one made smaller.
    put('three', 'steer', 'look', { images: [photo('1'), photo('2'), photo('3')] })
    show('', 'z')
    show('look\n\n[Image omitted: could not be resized below the inline image size limit.]\n[Image: original 4000x3000, displayed at 2000x1500.]', '1', 'small 2')
    expect(words).toEqual({ two: 'taken', same: 'taken', one: 'taken', three: 'taken' })
  })

  it('a message that comes out of its turn: taken, and nobody knows what became of those before it', () => {
    const { words, put, show } = start()
    for (const t of ['a', 'b', 'c']) put(t, 'steer', t)
    show('b')
    expect(words).toEqual({ a: 'unknown', b: 'taken' })
  })

  it("a stop between two turns: returned with the abort's answer, whether or not the end of the run was told before it", () => {
    const { q, words, put } = start()
    put('a', 'steer', 'a')
    q.event({ type: 'turn_end' })
    const [clear, abort] = [{ type: 'clear_queue' }, { type: 'abort' }]
    q.wrote(clear)
    q.event({ type: 'queue_update', steering: [], followUp: [] })
    q.answered(clear, { ok: true, data: { steering: ['a'], followUp: [] } })
    q.wrote(abort)
    expect(words).toEqual({})
    q.answered(abort, { ok: true, data: undefined })
    expect(words).toEqual({ a: 'returned' })
  })

  it('a run that fails with thousands waiting takes no longer for each of them', () => {
    const { q, words, put } = start()
    q.event({ type: 'turn_end' })
    for (let n = 0; n < 3000; n++) put(`${n}`, 'steer', '')
    const from = performance.now()
    q.event({ type: 'message_start', message: { role: 'assistant', content: [] } })
    expect(performance.now() - from).toBeLessThan(100)
    expect(words['0']).toBe('unknown')
    expect(new Set(Object.values(words))).toEqual(new Set(['unknown']))
  })

  it('Pi ends: what waits, what is on its way and a prompt it has not shown are returned', () => {
    const { q, words, put } = start()
    put('waits', 'follow_up', 'a')
    const [prompt, late] = [{ type: 'prompt', message: 'p' }, { type: 'steer', message: 'l' }]
    q.wrote(prompt, { n: 'prompt' })
    q.answered(prompt, { ok: true, data: { disposition: 'started' } })
    q.wrote(late, { n: 'late' })
    q.end()
    expect(words).toEqual({ waits: 'returned', prompt: 'returned', late: 'returned' })
    expect(q.empty).toBe(true)
  })
})
