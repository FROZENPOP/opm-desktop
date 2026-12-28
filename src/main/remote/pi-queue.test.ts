// The account of Pi's queue against a model of Pi: random runs, with every step where something else can come between.
// The model follows Pi 1.8.0 (agent-loop.js runLoop, agent.js continue, agent-session.js _handleAgentEvent, _queueSteer,
// clearQueue and _startRun, rpc-mode.js shutdown) and knows of each message where it is. The account gets only what Pi writes, later.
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
  kind?: string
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
  /** It says nothing any more: it is on its way out. */
  silent = false
  /** A run failed, with or without something that it had taken up. */
  failed = false
  file = 0
  constructor(
    private rnd: () => number,
    private all: boolean,
    private fails: number,
    private to: { event(e: PiEvent): void; answer(cmd: Cmd, r: RpcResult<unknown>): void }
  ) {}
  emit(e: PiEvent): void {
    if (!this.silent) this.out.push(() => this.to.event(e))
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
            this.failed = true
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
        for (let i = this.aborted ? 0 : this.rnd() * 6; i > 0; i--) yield
        // An abort ends the answer that is coming in, and the run with it; one that comes later, only the next answer.
        const cut = this.aborted
        more = !cut && this.rnd() < 0.4
        for (let i = more ? this.rnd() * 4 : 0; i > 0; i--) yield
        this.emit({ type: 'turn_end' })
        yield
        turned = true
        if (cut) return this.emit({ type: 'agent_end' })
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
    m.kind = cmd.type
    this.list[k].push(m.text)
    this.told()
    this[k].push(m)
    m.where = 'queue'
    this.answer(cmd, { ok: true, data: { disposition: 'queued' } })
  }
  messages = new Set<Msg>()
  /** Commands of an extension that wait for the owner's answer to a dialog. */
  dialogs: Cmd[] = []
  /** Its input ended, or it got a signal. */
  shutDown(): void {
    this.silent = true
    this.aborted = true
    while (this.run) this.step()
    this.leave()
  }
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
  /** Of those, with no message of the same text about and no run that failed. */
  needless: number
  /** Unknown because Pi ended in the middle of a run, or the window's removals ran into one another: how many, and of
   * how many. */
  rough: number
  roughKeys: number
  /** Texts a stop gave back although Pi took their message. */
  twice: number
  wrong: string[]
}

/** One random run. `same`: how often texts are the same. `fails`: how often Pi loses what it was taking up. */
function play(seed: number, fails = 0): Result {
  const rnd = random(seed)
  const pick = <X>(xs: readonly X[]): X => xs[Math.floor(rnd() * xs.length)]
  const result: Result = { keys: 0, unknown: 0, needless: 0, rough: 0, roughKeys: 0, twice: 0, wrong: [] }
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
  const texts = pick([['', 'a'], ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g'], undefined])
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
  let news = 0
  const say = (phone?: string): void => {
    // One of the window's own with the text that it is about to send again can't be told from it, and needn't be.
    const text = phone === undefined && busy ? `new ${++news}` : texts ? pick(texts) : `${++news}`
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
  /** Stops and removals that go on. The window's can run into one another, a phone's comes alone. */
  let busy = 0
  let clearing = 0
  const hasty = rnd() < 0.4
  let rough = false
  const phoneStops = (): void => {
    busy++
    const clear: Cmd = { type: 'clear_queue' }
    write(clear, undefined, (r) => {
      const d = (r.ok ? r.data : {}) as { steering?: string[]; followUp?: string[] }
      write({ type: 'abort' }, undefined, () => {
        busy--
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
        // Pi answered as it went, with no word of the run's end.
        for (const t of more) if (!pi.silent && sent.filter((m) => m.text === t).length < 2) result.wrong.push(`${JSON.stringify(t)} came back, and Pi has it`)
        result.twice += more.length
        for (const b of back) if (b.tag && !b.tag.word) result.wrong.push(`${b.tag.name} came back without a last word`)
      })
    })
  }
  /** What the window does next, at once or in its own time: also after the account stopped waiting for it. */
  const soon: (() => void)[] = []
  const next = (f: () => void): void => (rnd() < 0.5 ? f() : void soon.push(f))
  const windowClears = (stop: boolean): void => {
    busy++
    if (clearing++ || queue.removing) rough = true
    const clear: Cmd = { type: 'clear_queue' }
    queue.fromWindow(clear)
    write(clear, undefined, (r) => {
      const d = (r.ok ? r.data : {}) as { steering: string[]; followUp: string[] }
      const from = Date.now()
      let answered = from
      let late = false
      const plain = (pi.out4.get(clear) ?? []).filter((m) => !m.photos.length)
      if (stop) {
        return next(() => {
          if (Date.now() - from >= 1000) rough = true
          // After the end of the wait, and after a removal that began since, it can't be told from that one's own.
          if (Date.now() - from >= 1000 && clearing > 1) return void (busy--, clearing--)
          const abort: Cmd = { type: 'abort' }
          queue.fromWindow(abort)
          write(abort, undefined, () => (busy--, clearing--))
        })
      }
      // As the window's store does it: the one that was clicked goes, the others are sent again, one after the other, its
      // own with their photos, but not one that Pi has shown since.
      const known = [...(pi.out4.get(clear) ?? [])]
      const rest = (['steer', 'follow_up'] as const).flatMap((type) =>
        (type === 'steer' ? d.steering : d.followUp)
          .toReversed()
          .map((text) => {
            const i = known.findLastIndex((m) => m.kind === type && m.text === text)
            const of = i < 0 ? undefined : known.splice(i, 1)[0]
            return { type, text, of, photos: of && !of.tag ? of.photos : [] }
          })
          .toReversed()
      )
      if (rest.length) rest.splice(Math.floor(rnd() * rest.length), 1)
      const again = (): void => {
        let x = rest.shift()
        while (x?.of?.where === 'taken' && !texts) x = rest.shift()
        if (!x) return void (busy--, clearing--)
        const { photos } = x
        const cmd: Cmd = message(x.type, { text: x.text, photos, where: 'sent' })
        copied = undefined
        queue.fromWindow(cmd)
        // Whose copy it is: of a phone's that Pi let go of, with this text and no photos. Of several the account may
        // choose, but it can't call all of them returned. Pi also lists the text of one that a run took and may lose.
        const its = plain.filter((m) => m.kind === x.type && m.text === x.text && m.tag)
        const lost = sent.filter((m) => (m.lost || m.where === 'flight') && m.text === x.text && m.tag && !m.photos.length)
        const m = photos.length ? undefined : [...its, ...lost].find((o) => o.tag === copied) ?? its.find((o) => o.tag?.word === 'unknown') ?? its.at(-1)
        if (m && its.includes(m)) plain.splice(plain.indexOf(m), 1)
        // After the end of the wait, and all after it, are new messages, which can have the text of one in a removal since.
        late ||= Date.now() - answered >= 1000 || Date.now() - from >= 3000
        if (late) rough = true
        write(cmd, { text: x.text, photos, tag: m?.tag ?? (late ? copied : undefined), where: 'sent' }, () => {
          answered = Date.now()
          next(again)
        })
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
      if (by === undefined || !queue.removing) say(by)
    } else if (x < 0.93 && !busy && !queue.removing) phoneStops()
    else if (x < 0.95 && (hasty || (!busy && !queue.removing))) windowClears(rnd() < 0.5)
    else if (x < 0.952 && !busy && !queue.removing) write({ type: 'fork' })
    else if (x < 0.955) write({ type: 'get_state' })
    else if (x < 0.965) write({ type: 'prompt', message: '/ask' })
    else if (x < 0.97) for (const cmd of pi.dialogs.splice(0)) pi.answer(cmd, { ok: true, data: { disposition: 'handled' } })
    else if (x < 0.985) soon.shift()?.()
    else vi.advanceTimersByTime(pick([10, 400, 900, 1100]))
  }
  // A dialog may stay open for ever; every last word comes all the same.
  const ends = pick(['at rest', 'at rest', 'closed', 'closed', 'by itself', 'killed', 'never', 'never', 'never', 'never'])
  if (ends === 'closed') {
    // As the host does it; Pi may take longer than it is given.
    if (queue.holdsTagged) {
      let late = false
      const clear: Cmd = { type: 'clear_queue' }
      let answered = false
      const back = (): void => {
        for (const cmd of queue.others(clear) as Cmd[]) write(cmd, { text: String(cmd.message), photos: (cmd.images ?? []).map((x) => x.data), where: 'sent' })
      }
      write(clear, undefined, (r) => {
        answered = true
        if (r.ok && !late) back()
      })
      const steps = rnd() < 0.8 ? 40 : rnd() * 5
      for (let i = 0; i < steps; i++) {
        pi.take(line.splice(0))
        if (rnd() < 0.3) pi.step()
        deliver(rnd() * 6)
      }
      late = true
      if (!answered) back()
    }
  } else if (ends === 'at rest' || ends === 'never') settleAll()
  if (ends !== 'never') {
    if (pi.run) rough = true
    const wrote = pi.out.length
    if (ends === 'killed') pi.leave()
    else {
      pi.take(line.splice(0))
      if (pi.run) rough = true
      pi.shutDown()
    }
    deliver(rnd() < 0.8 ? Infinity : rnd() * wrote)
    // What it had said last never came, or an answer to a prompt.
    if (pi.out.length || pi.dialogs.length || line.some(({ cmd }) => cmd.type === 'prompt')) rough = true
    queue.end()
  }
  if (soon.length) rough = true // the window never got to it
  const lost = sent.some((m) => m.lost)
  if (rough) result.roughKeys = tags.length
  else result.keys = tags.length
  for (const t of tags) {
    const its = sent.filter((m) => m.tag === t)
    const truth = its.some((m) => m.where === 'taken') ? 'taken' : its.some((m) => m.where === 'queue') ? undefined : 'returned'
    const twin = sent.some((m) => m.tag !== t && its.some((x) => x.text === m.text))
    if (t.word === 'unknown' || (t.word === undefined && truth !== undefined && twin)) {
      if (rough) result.rough++
      else result.unknown++
      if (!pi.failed && !twin && !rough) result.needless++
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
    const bad: number[] = []
    let [keys, unknown, needless, twice, rough, roughKeys] = [0, 0, 0, 0, 0, 0]
    for (let seed = from; seed < from + runs; seed++) {
      const r = play(seed, fails)
      expect(r.wrong, `seed ${seed}`).toEqual([])
      keys += r.keys
      unknown += r.unknown
      needless += r.needless
      if (r.needless) bad.push(seed)
      twice += r.twice
      rough += r.rough
      roughKeys += r.roughKeys
    }
    if (process.env.OPM_QUEUE_RUNS) process.stdout.write(`${runs} runs, ${keys} messages with a key, ${unknown} unknown, ${needless} of them with no other of its text; ${twice} texts back twice; ${rough} more unknown of ${roughKeys} where Pi ended in a run or removals met\n`)
    expect(needless, `${bad}`).toBe(0)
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
    expect([words, q.removing]).toEqual([{ one: 'unknown', two: 'unknown', three: 'unknown' }, undefined])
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
    expect([words, q.removing]).toEqual([{ one: 'returned', two: 'returned', three: 'unknown' }, undefined])
    const three = resend('three')
    list(['two', 'three'])
    q.answered(three, ok({ disposition: 'queued' }))
    q.event({ type: 'message_start', message: { role: 'user', content: 'two' } })
    q.event({ type: 'message_start', message: { role: 'user', content: 'three' } })
    expect([copies, words]).toEqual([['two'], { one: 'returned', two: 'taken', three: 'unknown' }])
    expect(q.empty).toBe(true)
  })
})

describe('the window does something else before it has sent the others again', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const start = (again: (tag: { n: string }) => void = () => {}): { q: PiQueue<{ n: string }>; words: Record<string, LastWord>; list: string[]; steer(message: string, n?: string): RpcCommandInput; clear(): void } => {
    const words: Record<string, LastWord> = {}
    const q = new PiQueue<{ n: string }>({ ended: ({ n }, w) => (words[n] = w), again })
    const list: string[] = []
    const tell = (): void => q.event({ type: 'queue_update', steering: [...list], followUp: [] })
    return {
      q,
      words,
      list,
      steer(message, n) {
        const cmd = { type: 'steer', message }
        if (n === undefined) q.fromWindow(cmd)
        q.wrote(cmd, n === undefined ? undefined : { n })
        list.push(message)
        tell()
        q.answered(cmd, { ok: true, data: { disposition: 'queued' } })
        return cmd
      },
      clear() {
        const cmd = { type: 'clear_queue' }
        q.fromWindow(cmd)
        q.wrote(cmd)
        const steering = list.splice(0)
        tell()
        q.answered(cmd, { ok: true, data: { steering, followUp: [] } })
      }
    }
  }

  it('removes another before it is done: unknown for all that did not come again by then', () => {
    const { q, words, steer, clear } = start()
    for (const t of ['a', 'b', 'c', 'd']) steer(t, t)
    clear()
    steer('b')
    clear() // 'a' is gone, 'c' and 'd' still come, and of 'b' one more word is due
    expect(words).toEqual({ a: 'returned', b: 'unknown', c: 'unknown', d: 'unknown' })
    for (const t of ['c', 'b', 'd']) steer(t)
    for (const content of ['c', 'b', 'd']) q.event({ type: 'message_start', message: { role: 'user', content } })
    expect(words).toEqual({ a: 'returned', b: 'unknown', c: 'unknown', d: 'unknown' })
  })

  it('removes one after the other: when it is done with the first, all words are right', () => {
    const { q, words, steer, clear } = start()
    for (const t of ['a', 'b', 'c']) steer(t, t)
    clear()
    steer('a')
    steer('b')
    clear() // at once, with nothing that told of the end of the first
    steer('b')
    vi.advanceTimersByTime(1000)
    q.event({ type: 'message_start', message: { role: 'user', content: 'b' } })
    expect([words, q.empty]).toEqual([{ a: 'returned', b: 'taken', c: 'returned' }, true])
  })

  it("removes one right after a Stop: the Stop's abort, which comes only now, is not the end of the removal", () => {
    const { q, words, steer, clear } = start()
    clear()
    for (const t of ['a', 'b']) steer(t, t)
    clear()
    q.fromWindow({ type: 'abort' })
    expect([words, q.removing !== undefined]).toEqual([{ a: 'unknown', b: 'unknown' }, true])
    steer('b')
    vi.advanceTimersByTime(1000)
    expect(q.removing).toBeUndefined()
  })

  it('is slow, so that the wait is over: nobody knows which removal what it sends then is of', () => {
    const { q, words, steer, clear } = start()
    for (const t of ['a', 'b', 'x']) steer(t)
    clear()
    vi.advanceTimersByTime(1000)
    expect(q.removing).toBeUndefined()
    for (const t of ['c', 'd']) steer(t, t)
    clear()
    expect(words).toEqual({ c: 'unknown', d: 'unknown' })
    const slow = { type: 'steer', message: 'd' } // the wait goes on while Pi takes one
    q.fromWindow(slow)
    q.wrote(slow)
    vi.advanceTimersByTime(1500)
    expect(q.removing).toBeDefined()
    q.event({ type: 'queue_update', steering: ['d'], followUp: [] })
    q.answered(slow, { ok: true, data: { disposition: 'queued' } })
    vi.advanceTimersByTime(1000)
    expect(q.removing).toBeUndefined()
    // That one came to its end, so the next is followed again.
    q.event({ type: 'message_start', message: { role: 'user', content: 'd' } })
    q.event({ type: 'queue_update', steering: [], followUp: [] })
    for (const t of ['e', 'f']) steer(t, t)
    clear()
    q.fromWindow({ type: 'abort' })
    expect(words).toEqual({ c: 'unknown', d: 'unknown', e: 'returned', f: 'returned' })
  })

  it('takes one of several with the same text: one with a photo is returned, and the other is in the conversation, however they lay', () => {
    for (const order of [['photo', 'plain'], ['plain', 'photo'], ['photo', 'x', 'plain'], ['plain', 'x', 'photo'], ['mine', 'plain'], ['plain', 'mine']]) {
      const { q, words, steer, clear, list } = start()
      for (const n of order) {
        const cmd = { type: 'steer', message: n === 'x' ? 'x' : 'look', ...(n === 'photo' ? { images: [{ type: 'image', data: 'p' }] } : {}) }
        q.wrote(cmd, n === 'mine' ? undefined : { n })
        list.push(cmd.message)
        q.event({ type: 'queue_update', steering: [...list], followUp: [] })
        q.answered(cmd, { ok: true, data: { disposition: 'queued' } })
      }
      clear() // it takes out the first 'look'
      if (order.includes('x')) steer('x')
      steer('look')
      vi.advanceTimersByTime(1000)
      for (const content of list) q.event({ type: 'message_start', message: { role: 'user', content } })
      expect(words, order.join()).toEqual({ plain: 'taken', ...(order.includes('photo') ? { photo: 'returned' } : {}), ...(order.includes('x') ? { x: 'taken' } : {}) })
    }
  })

  /** 'x', the window's 'look' with the photo 'p', and a phone's 'text' wait, and the window has cleared them. */
  const withPhoto = (): Pick<ReturnType<typeof start>, 'q' | 'words'> & { copies: string[]; sends(message: string, photo?: string): void } => {
    const copies: string[] = []
    const { q, words, list, clear } = start(({ n }) => copies.push(n))
    const sends = (message: string, photo?: string, n?: string): void => {
      const cmd = { type: 'steer', message, ...(photo ? { images: [{ type: 'image', data: photo }] } : {}) }
      if (n === undefined) q.fromWindow(cmd)
      q.wrote(cmd, n === undefined ? undefined : { n })
      list.push(message)
      q.event({ type: 'queue_update', steering: [...list], followUp: [] })
      q.answered(cmd, { ok: true, data: { disposition: 'queued' } })
    }
    sends('x')
    sends('look', 'p')
    sends('text', undefined, 'text')
    clear()
    return { q, words, copies, sends }
  }

  it("sends its own again with their photos: a phone's message behind them keeps its place", () => {
    const { q, words, copies, sends } = withPhoto()
    sends('look', 'p') // 'x' is the one it took out
    sends('text')
    expect(copies).toEqual(['text'])
    expect(words).toEqual({ text: 'returned' }) // the first copy
    vi.advanceTimersByTime(5000)
    q.event({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', data: 'p' }] } })
    q.event({ type: 'message_start', message: { role: 'user', content: 'text' } })
    expect(words).toEqual({ text: 'taken' })
  })

  it('sends a new message with the text of one that waits and another photo: that is not the one sent again', () => {
    const { q, words, copies, sends } = withPhoto()
    sends('look', 'other')
    sends('text') // after 'x' and 'look', of which neither came: a new one too, as far as can be told
    expect(copies).toEqual([])
    expect(q.removing).toBeDefined()
    vi.advanceTimersByTime(5000)
    expect(words).toEqual({ text: 'unknown' })
  })

  it('sends a new message with the text of one that waits: those before that are not gone', () => {
    const { q, words, steer, clear } = start()
    for (const t of ['a', 'b', 'c', 'd', 'e']) steer(t, t)
    clear()
    steer('d') // new
    expect(words).toEqual({})
    steer('a')
    steer('c') // b is the one it took out
    steer('e') // new
    expect(words).toEqual({ a: 'returned', b: 'returned', c: 'returned' }) // their first copies
    steer('d')
    steer('e')
    expect(words).toEqual({ a: 'returned', b: 'returned', c: 'returned', d: 'returned', e: 'returned' })
    expect(q.removing).toBeUndefined()
  })

  it('can send again only what Pi lists', () => {
    const { q, words, steer } = start()
    for (const t of ['a', 'b']) steer(t, t)
    const cmd = { type: 'clear_queue' }
    q.fromWindow(cmd)
    q.wrote(cmd)
    q.answered(cmd, { ok: true, data: { steering: ['b'], followUp: [] } })
    expect(words).toEqual({ a: 'returned' })
  })

  it('sends again what a failed run took with it, as Pi still lists that: the others keep their places', () => {
    const { q, words, steer, clear, list } = start()
    q.event({ type: 'agent_start' })
    for (const t of ['x', 'a', 'x', 'b']) steer(t, t === 'x' ? `x${list.length}` : t)
    q.event({ type: 'turn_end' })
    q.event({ type: 'message_start', message: { role: 'assistant', content: [] } }) // with it went the first x
    q.event({ type: 'queue_update', steering: ['x', 'x', 'b'], followUp: [] })
    q.event({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'a' }] } })
    list.splice(1, 1)
    expect(words).toEqual({ x0: 'unknown', a: 'taken' })
    clear()
    steer('x') // the lost one, or the other: the text is the same
    vi.advanceTimersByTime(900)
    steer('x')
    expect(words).toEqual({ x0: 'unknown', a: 'taken', x2: 'returned' }) // its first copy
    vi.advanceTimersByTime(900)
    expect(q.removing).toBeDefined()
    vi.advanceTimersByTime(100)
    expect(words).toEqual({ x0: 'unknown', a: 'taken', x2: 'returned', b: 'returned' })
  })

  it('sends a new message, or stops', () => {
    const { q, words, steer, clear } = start()
    for (const t of ['a', 'b', 'c']) steer(t, t)
    clear()
    steer('new')
    expect(words).toEqual({})
    const sending = { type: 'steer', message: 'b' }
    q.fromWindow(sending)
    q.wrote(sending)
    // Before Pi's answer it sends nothing again, so this is a new one; nor does it stop here without another clear.
    q.fromWindow({ type: 'steer', message: 'c' })
    q.fromWindow({ type: 'abort' })
    expect(words).toEqual({ a: 'returned', b: 'returned' })
    q.event({ type: 'queue_update', steering: ['new', 'b'], followUp: [] })
    q.answered(sending, { ok: true, data: { disposition: 'queued' } })
    expect(words).toEqual({ a: 'returned', b: 'returned' })
    q.fromWindow({ type: 'abort' })
    expect(words).toEqual({ a: 'returned', b: 'returned', c: 'unknown' })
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

  it("keeps the photos of the window's own only: a phone's are never put back", () => {
    const { q, put } = start()
    put('a', 'steer', 'a', { images: [photo('PHONE')] })
    q.wrote({ type: 'steer', message: 'own', images: [photo('OWN')] })
    expect([JSON.stringify(q).includes('PHONE'), JSON.stringify(q).includes('OWN')]).toEqual([false, true])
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

  it.each([
    ['at rest', 'returned', []],
    ['after a run', 'returned', [{ type: 'agent_start' }, { type: 'agent_settled' }]],
    ['in a run, when it can take them up without a word', 'unknown', [{ type: 'agent_start' }]]
  ])('Pi ends %s: what waits and what is on its way are %s', (_when, word, events) => {
    const { q, words, put } = start()
    for (const e of events) q.event(e)
    put('waits', 'steer', 'a')
    put('later', 'follow_up', 'a')
    q.wrote({ type: 'steer', message: 'l' }, { n: 'late' })
    q.end()
    expect(words).toEqual({ waits: word, later: word, late: word })
    expect(q.empty).toBe(true)
  })

  it.each([true, false])('Pi ends with a prompt that it has not shown (answered: %s): nobody knows', (answered) => {
    const { q, words, put } = start()
    put('waits', 'follow_up', 'a')
    const prompt = { type: 'prompt', message: 'p' }
    q.wrote(prompt, { n: 'prompt' })
    if (answered) q.answered(prompt, { ok: true, data: { disposition: 'started' } })
    q.end()
    expect(words).toEqual({ waits: 'unknown', prompt: 'unknown' })
  })

  it("Pi's queue is cleared before it ends in a run: returned, but not what it may have been taking up; what isn't a phone's can go back", () => {
    const { q, words, put } = start()
    const clear = (steering: string[]): RpcCommandInput => {
      const cmd = { type: 'clear_queue' }
      q.wrote(cmd)
      q.event({ type: 'queue_update', steering: [], followUp: [] })
      q.answered(cmd, { ok: true, data: { steering, followUp: [] } })
      return cmd
    }
    q.event({ type: 'agent_start' })
    q.event({ type: 'message_start', message: { role: 'assistant', content: [] } })
    expect(q.holdsTagged).toBe(false)
    q.wrote({ type: 'steer', message: 'own', images: [photo('x')] })
    q.event({ type: 'queue_update', steering: ['own'], followUp: [] })
    expect(q.holdsTagged).toBe(false)
    put('a', 'steer', 'a', { list: ['own', 'a'] })
    expect(q.holdsTagged).toBe(true)
    expect(q.others(clear(['own', 'a']))).toEqual([{ type: 'steer', message: 'own', images: [photo('x')] }])
    expect(words).toEqual({ a: 'returned' })
    put('b', 'steer', 'b', { list: ['b'] })
    q.event({ type: 'turn_end' })
    clear(['b'])
    // Answered without a word of the run's end: it is on its way out.
    q.answered({ type: 'abort' }, { ok: true, data: undefined })
    expect(words).toEqual({ a: 'returned' })
    q.end()
    expect(words).toEqual({ a: 'returned', b: 'unknown' })
  })
})
