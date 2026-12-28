// The window's store against a model of Pi: random sends, removals, Stops, refusals, switches and ends, at every step
// where something else can come between, and mostly with messages that Pi's list can't tell apart. The model follows Pi
// 1.8.0 (agent-loop.js runLoop, agent-session.js _handleAgentEvent, clearQueue and _startRun). It knows where each
// message is; the store gets only what Pi writes, later, and an answer often after the events that Pi wrote after it.
// At rest every message is in one place: the conversation, Pi's queue, the box, or removed by the person.
// A longer run: OPM_WAITING_RUNS=100000 npx vitest run src/renderer/src/store/waiting.random.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExitInfo, PiApi, PiEvent, RpcCommandInput, RpcResult } from '../../../shared/ipc'
import { connectPi, emptySession, onDropped, usePiStore } from '.'
import type { Draft } from '../features/chat/drafts'

const st = (): ReturnType<typeof usePiStore.getState> => usePiStore.getState()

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

type Kind = 'steering' | 'followUp'
const KINDS = ['steering', 'followUp'] as const
const ORDER = ['event', 'answer', 'switch'] as const
interface Msg {
  text: string
  /** Each photo is in one message only. Pi makes a `big` one smaller. */
  photos: string[]
  /** Sent by a phone: the window hears only its text. */
  phone?: boolean
}
type Cmd = RpcCommandInput & { images?: { data: string }[] }
const nameOf = (text: string, photos: string[]): string => [text, ...photos].join('+')
const big = (photo: string): boolean => photo.startsWith('big')

class ModelPi {
  /** What Pi wrote and the window hasn't got. */
  out: { what: (typeof ORDER)[number]; go: () => void }[] = []
  real: Record<Kind, Msg[]> = { steering: [], followUp: [] }
  told: Record<Kind, string[]> = { steering: [], followUp: [] }
  hand: Msg[] = []
  /** The prompt that began the run. */
  first?: Msg
  conversation: Msg[] = []
  phones: Msg[] = []
  /** The texts that a phone has sent and the window hasn't heard of. */
  arriving: string[] = []
  run?: Generator<string, void>
  /** Where the run is: 'answer' while Pi answers, 'compacting', or between. */
  at = ''
  aborted = false
  idle: (() => void)[] = []
  file = 0
  shrunk = 0
  /** The queue was cleared since Pi's last answer began. */
  wiped = false
  /** What that took out, with what it had in hand then. */
  cleared: { m: Msg; hand: Msg[] }[] = []
  /** What Pi leaves open has happened: see `open` in Result. */
  open = false
  constructor(
    private rnd: () => number,
    private all: boolean,
    private fails: number,
    private event: (e: object) => void
  ) {}
  emit(e: object): void {
    this.out.push({ what: 'event', go: () => this.event(e) })
  }
  list(): void {
    this.emit({ type: 'queue_update', steering: [...this.told.steering], followUp: [...this.told.followUp] })
  }
  private drain(k: Kind): Msg[] {
    const got = this.all ? this.real[k].splice(0) : this.real[k].splice(0, 1)
    this.hand.push(...got)
    return got
  }
  private *show(m: Msg): Generator<string, void> {
    const can = m.photos.every(big)
    const looks = (x: Msg): boolean => x.text === m.text && (x.phone ? m.phone || can : x.photos.length === m.photos.length && can)
    if (this.cleared.some((c) => c.m !== m && !c.hand.includes(m) && looks(c.m))) this.open = true
    const k = KINDS.find((x) => this.told[x].includes(m.text))
    if (k) {
      this.told[k].splice(this.told[k].indexOf(m.text), 1)
      this.list()
    }
    if (m.photos.length) yield '' // it looks at their size
    const notes = m.photos.filter(big).map(() => '[Image: original 9000x9000]')
    const text = notes.length ? `${m.text}\n\n${notes.join('\n')}` : m.text
    this.hand = this.hand.filter((x) => x !== m)
    this.conversation.push(m)
    this.emit({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text }, ...m.photos.map((p) => ({ type: 'image', data: big(p) ? `smaller ${++this.shrunk}` : p }))] } })
    yield ''
  }
  private *compact(): Generator<string, void> {
    this.emit({ type: 'compaction_start', reason: 'threshold' })
    for (let i = this.rnd() * 14; i > 0 && !this.aborted; i--) yield 'compacting'
    this.emit({ type: 'compaction_end', reason: 'threshold', aborted: this.aborted, willRetry: false })
    yield ''
  }
  private answer(stopReason?: string): void {
    this.cleared = []
    this.wiped = false
    this.emit({ type: 'message_start', message: { role: 'assistant', content: [], stopReason } })
  }
  private *loop(first: Msg[], skip: boolean): Generator<string, void> {
    this.emit({ type: 'agent_start' })
    this.emit({ type: 'turn_start' })
    yield ''
    for (const m of first) yield* this.show(m)
    let pending = skip ? [] : this.drain('steering')
    let turned = false
    for (;;) {
      let more = true
      while (more || pending.length) {
        if (turned) {
          yield ''
          if (this.rnd() < 0.35) yield* this.compact()
          if (this.rnd() < this.fails) {
            // It loses what it had in hand, and still lists it.
            this.hand = []
            this.answer('error')
            this.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'error' }, toolResults: [] })
            this.emit({ type: 'agent_end', messages: [], willRetry: false })
            return
          }
          if (!pending.length) pending = this.drain('steering')
          this.emit({ type: 'turn_start' })
          yield ''
        }
        for (const m of pending) yield* this.show(m)
        yield ''
        this.answer(this.aborted ? 'aborted' : undefined)
        for (let i = this.aborted ? 0 : 1 + this.rnd() * 6; i > 0 && !this.aborted; i--) yield 'answer'
        const cut = this.aborted
        more = !cut && this.rnd() < 0.5
        this.emit({ type: 'turn_end', message: { role: 'assistant', stopReason: cut ? 'aborted' : 'stop' }, toolResults: more ? [{}] : [] })
        turned = true
        if (cut) return this.emit({ type: 'agent_end', messages: [], willRetry: false })
        pending = this.drain('steering')
      }
      pending = this.drain('followUp')
      if (!pending.length) break
    }
    this.emit({ type: 'agent_end', messages: [], willRetry: false })
    yield ''
  }
  private *start(m: Msg): Generator<string, void> {
    yield* this.loop([m], false)
    for (;;) {
      if (!this.aborted && this.rnd() < 0.2) yield* this.compact()
      if (this.aborted || !(this.real.steering.length + this.real.followUp.length)) break
      const steering = this.real.steering.length > 0
      yield* this.loop(this.drain(steering ? 'steering' : 'followUp'), steering)
    }
    this.emit({ type: 'agent_settled', aborted: this.aborted })
  }
  step(): void {
    if (!this.run) return
    const { done, value } = this.run.next()
    this.at = value ?? ''
    if (!done) return
    this.run = undefined
    for (const f of this.idle.splice(0)) f()
  }
  /** The list of the conversation before, until the window has asked. */
  before?: string[]
  leave(): void {
    this.before = [...this.told.steering, '|', ...this.told.followUp]
    this.conversation.push(...this.hand.filter((m) => m === this.first)) // a prompt doesn't wait
    this.run = undefined
    this.at = ''
    this.hand = []
    this.real = { steering: [], followUp: [] }
    this.told = { steering: [], followUp: [] }
    for (const f of this.idle.splice(0)) f()
  }
  /** `on`: the conversation that the window thought Pi was in. */
  take(cmd: Cmd, answer: (r: RpcResult<unknown>) => void, phone = false, on = ''): void {
    const back = (r: RpcResult<unknown>): void => void this.out.push({ what: 'answer', go: () => answer(r) })
    const say = (data?: unknown): void => back({ ok: true, data })
    const no = (error: string): void => back({ ok: false, error })
    const m: Msg = { text: String(cmd.message ?? ''), photos: (cmd.images ?? []).map((x) => x.data), phone }
    if (cmd.type === 'steer' || cmd.type === 'follow_up') {
      if (this.rnd() < 0.04) return no('No.')
      const k = cmd.type === 'steer' ? 'steering' : 'followUp'
      this.told[k].push(m.text)
      this.list()
      if (phone) this.out.push({ what: 'event', go: () => void this.arriving.shift() })
      const now = [...this.told.steering, '|', ...this.told.followUp].join()
      if (phone && this.before?.some((_, i, b) => b.toSpliced(i, 1).join() === now)) this.open = true
      if (phone && this.wiped && [...this.cleared.map((c) => c.m), ...this.hand].some((x) => x.text === m.text)) this.open = true
      this.real[k].push(m)
      if (phone) this.phones.push(m)
      say({ disposition: 'queued' })
    } else if (cmd.type === 'prompt') {
      if (m.text.startsWith('/')) return say({ disposition: 'handled' })
      if (this.run) return no('Agent is already processing.')
      this.aborted = false
      this.hand.push((this.first = m))
      this.run = this.start(m)
      say({ disposition: 'started' })
    } else if (cmd.type === 'clear_queue') {
      const data = this.told
      if (this.run && this.at !== 'answer') this.wiped = true
      if (this.wiped) this.cleared.push(...[...this.real.steering, ...this.real.followUp].map((x) => ({ m: x, hand: [...this.hand] })))
      this.real = { steering: [], followUp: [] }
      this.told = { steering: [], followUp: [] }
      this.list()
      say(data)
    } else if (cmd.type === 'abort') {
      if (!this.run) return say()
      this.aborted = true
      this.idle.push(say)
    } else if (cmd.type === 'get_state') {
      const { before } = this
      const heard = (): void => void (this.before === before && on === `/s/${this.file}.jsonl` && (this.before = undefined))
      const all = this.all ? 'all' : 'one-at-a-time'
      say({ sessionFile: `/s/${this.file}.jsonl`, isStreaming: !!this.run, messageCount: this.conversation.length, pendingMessageCount: this.told.steering.length + this.told.followUp.length, steeringMode: all, followUpMode: all })
      this.out.push({ what: 'answer', go: heard })
    } else if (cmd.type === 'get_messages') say({ messages: [] })
    else say({})
  }
}

interface Setup {
  /** How often a run fails with a message in hand. */
  fails?: number
  /** The texts, from which one is taken. */
  texts: string[]
  /** How often a message has photos (always when it has no text), and how often Pi makes them smaller. */
  photos: number
  big: number
  phone?: boolean
}
interface Result {
  wrong: string[]
  /** In this run something happened that no word of Pi tells apart from something else:
   * - Pi cleared a message between two answers, and before its next answer took up one that was sent after that and looks
   *   the same: no photos, or as many, all of them made smaller.
   * - A phone sent the same text as the window at the same moment, before the window heard of the one or the other; or
   *   the same text as one that Pi had taken out, right after the queue was cleared. Pi's list names only the text.
   * - A phone's Stop cleared the queue while Pi wasn't answering, where a message taken up looks like that.
   * - A phone's Stop or message came first in the conversation that Pi went on in, before the window heard what waits
   *   there, and Pi's list is what the old one would be after one more of it was taken up. */
  open: boolean
  messages: number
  log: string[]
}

async function play(seed: number, setup: Setup): Promise<Result> {
  const rnd = random(seed)
  const pick = <X>(xs: readonly X[]): X => xs[Math.floor(rnd() * xs.length)]
  const wrong: string[] = []
  const log: string[] = []
  const key = `k${seed}`
  let event!: (k: string, e: PiEvent) => void
  let exit!: (k: string, i: ExitInfo) => void
  let known = '/s/0.jsonl'
  let over = false
  let gone = false
  /** What the window wrote and Pi hasn't got. */
  const line: { cmd: Cmd; answer: (r: RpcResult<unknown>) => void; phone?: boolean; on?: string }[] = []
  /** The texts of the messages that the window has sent and heard nothing of. */
  const flying: string[] = []
  const all = rnd() < 0.15
  const model = new ModelPi(rnd, all, setup.fails ?? 0, (e) => {
    log.push(`      <- ${JSON.stringify(e)}`)
    event(key, e as PiEvent)
  })
  const pi = {
    // Main knows first that Pi has another file, and refuses what was meant for the one before.
    send: (_k: string, cmd: Cmd, on?: string) =>
      new Promise<RpcResult<unknown>>((answer) => {
        if (on !== undefined && on !== known) return answer({ ok: false, error: 'Pi went on in another conversation.' })
        const ended = (): void => answer({ ok: false, error: 'Pi is not running.' })
        if (over) return gone ? ended() : void model.out.push({ what: 'answer', go: ended }) // main reads first what Pi still wrote
        log.push(`   -> ${JSON.stringify({ ...cmd, images: cmd.images?.map((x) => x.data) })}`)
        const text = cmd.type === 'steer' || cmd.type === 'follow_up' ? String(cmd.message) : undefined
        if (text !== undefined) flying.push(text)
        if (text !== undefined && model.arriving.includes(text)) model.open = true
        line.push({
          cmd,
          on: known,
          answer: (r) => {
            if (text !== undefined) flying.splice(flying.indexOf(text), 1)
            answer(r)
          }
        })
      }),
    onEvent: (cb: typeof event) => ((event = cb), () => {}),
    onExit: (cb: typeof exit) => ((exit = cb), () => {})
  }
  vi.stubGlobal('window', { pi })
  usePiStore.setState({ sessions: { [key]: { ...emptySession(key, '/w', known) } }, activeKey: key })
  const off = connectPi(pi as unknown as PiApi)
  /** Everything ever sent by the window or a phone, and what is in the box. */
  const sent: string[] = []
  const box: string[] = []
  /** Removed by the person: the message itself where that is known, else its text. */
  const clicked: { name?: string; text: string }[] = []
  const inBox = (from: string, drafts: Draft[]): void => {
    if (drafts.length) log.push(`  ${from}: ${drafts.map((d) => nameOf(d.text, d.attachments.map((a) => a.name))).join(', ')}`)
    for (const d of drafts) box.push(nameOf(d.text, d.attachments.map((a) => a.name)))
  }
  const offDropped = onDropped((_s, drafts) => inBox('given back', drafts))
  let doing = 0
  const track = (p: Promise<unknown>): void => {
    doing++
    void p.finally(() => doing--)
  }
  let photo = 0

  const say = (): void => {
    const text = pick(setup.texts)
    const photos = text === '' || rnd() < setup.photos ? Array.from({ length: rnd() < 0.15 ? 2 : 1 }, () => `${rnd() < setup.big ? 'big' : 'p'}${++photo}`) : []
    const name = nameOf(text, photos)
    const draft: Draft = { text, attachments: photos.map((data, id) => ({ id, kind: 'image', name: data, size: 1, mimeType: 'image/png', data, file: new Blob() })) }
    const images = photos.map((data) => ({ type: 'image' as const, data, mimeType: 'image/png' }))
    const how = st().sessions[key].status === 'idle' ? 'prompt' : pick(['steer', 'steer', 'followUp'] as const)
    log.push(`${how} ${name}`)
    sent.push(name)
    track((how === 'prompt' ? st().prompt(key, text, images) : st()[how](key, text, images, draft)).then((ok) => !ok && inBox('refused', [draft])))
  }
  const phoneSays = (): void => {
    const text = pick(['phone', 'phone', ...setup.texts])
    const photos = text === '' || rnd() < 0.3 ? [`${rnd() < setup.big ? 'big' : 'p'}${++photo}`] : []
    log.push(`phone ${nameOf(text, photos)}`)
    sent.push(text)
    model.arriving.push(text)
    if (flying.includes(text)) model.open = true
    line.push({ cmd: { type: 'steer', message: text, images: photos.map((data) => ({ data })) } as Cmd, answer: (r) => !r.ok && (box.push(text), model.arriving.shift()), phone: true })
  }
  /** It gets all texts that Pi names, the window's too. */
  const phoneStops = (): void => {
    log.push('Stop on the phone')
    const theirs = (r: RpcResult<unknown>): void => {
      if (r.ok) clicked.push(...Object.values(r.data as Record<Kind, string[]>).flat().map((text) => ({ text })))
      line.push({ cmd: { type: 'abort' }, answer: () => {} })
    }
    line.push({ cmd: { type: 'clear_queue' }, answer: theirs, phone: true })
  }
  /** `exactly`: the chips are what waits, so the one that is clicked is known. */
  const click = (exactly: boolean): void => {
    const { queue } = st().sessions[key]
    const kind = pick(KINDS)
    if (!queue[kind].length) return
    const i = Math.floor(rnd() * queue[kind].length)
    const text = queue[kind][i]
    const m = exactly ? model.real[kind][i] : undefined
    log.push(`remove ${kind} ${i} ${m ? nameOf(m.text, m.photos) : text}`)
    clicked.push({ text, name: m && names([m])[0] })
    track(st().removeQueued(key, kind, i, text).then((d) => inBox('back from a removal', d)))
  }
  const stop = (): void => {
    log.push('Stop')
    track(st().abort(key).then((d) => inBox('back from Stop', d)))
  }
  const goOn = (): void => {
    log.push('switch')
    model.leave()
    const file = `/s/${++model.file}.jsonl`
    model.out.push({
      what: 'switch',
      go: () => {
        known = file
        st().wentOn(key, file)
      }
    })
  }
  /** What Pi wrote in one piece: main passes the events on at once, and the answers right after that (pi-process.ts). */
  const deliver = async (n: number): Promise<void> => {
    const at = model.out.findIndex((x) => x.what === 'switch')
    const piece = model.out.splice(0, at < 0 ? n : Math.min(n, at + 1))
    if (rnd() < 0.5) piece.sort((a, b) => ORDER.indexOf(a.what) - ORDER.indexOf(b.what))
    for (const { go } of piece) {
      go()
      await pass(0)
    }
  }
  const take = (n: number): void => {
    for (const { cmd, answer, phone, on: file } of line.splice(0, n)) {
      if (phone && cmd.type === 'clear_queue' && (model.at !== 'answer' || model.before)) model.open = true
      model.take(cmd, answer, phone, file)
    }
  }
  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  /** Until nothing is under way: Pi rests, or is in the middle of an answer. */
  const rest = async (idle: boolean): Promise<void> => {
    let quiet = 0
    for (let i = 0; i < 5000 && quiet < 3; i++) {
      take(Infinity)
      if (model.run && (idle || model.at !== 'answer' || model.idle.length)) model.step()
      while (model.out.length) await deliver(Infinity)
      await pass(10)
      quiet = line.length || model.out.length || doing || (model.run && (idle || model.at !== 'answer')) ? 0 : quiet + 1
    }
    if (quiet < 3) wrong.push('it never came to rest')
  }
  const names = (list: Msg[]): string[] => list.map((m) => nameOf(m.text, m.phone ? [] : m.photos))
  const check = (when: string): void => {
    const waits = [...model.real.steering, ...model.real.followUp]
    const left = [...sent]
    log.push(`= ${when}: conversation ${names(model.conversation)} | waits ${names(waits)} | box ${box}`)
    for (const name of [...names(model.conversation), ...names(waits), ...box]) {
      const i = left.indexOf(name)
      if (i < 0) wrong.push(`${when}: ${name} is in two places`)
      else left.splice(i, 1)
    }
    const may = [...clicked]
    for (const name of left) {
      let i = may.findIndex((c) => c.name === name)
      if (i < 0) i = may.findIndex((c) => c.name === undefined && c.text === name.split('+')[0])
      if (i < 0) wrong.push(`${when}: ${name} is lost`)
      else may.splice(i, 1)
    }
    for (const c of clicked) if (c.name?.includes('+') && (names(waits).includes(c.name) || box.includes(c.name))) wrong.push(`${when}: ${c.name} was removed, and is still there`)
    const { queue } = st().sessions[key]
    const chips = JSON.stringify([queue.steering, queue.followUp])
    const should = JSON.stringify([model.real.steering.map((m) => m.text), model.real.followUp.map((m) => m.text)])
    if (st().sessions[key].status !== 'exited' && chips !== should) wrong.push(`${when}: the chips are ${chips}, and ${should} waits`)
  }

  void st().refreshState(key)
  await rest(true)
  let inHand = 0
  let late = 0
  for (let phase = 0; phase < 6 && !wrong.length; phase++) {
    let exactly = true
    const steps = 5 + rnd() * 60
    for (let i = 0; i < steps; i++) {
      const x = rnd()
      if (x < 0.3) model.step()
      else if (x < 0.55) await deliver(Math.ceil(rnd() * 4))
      else if (x < 0.72) take(rnd() < 0.8 ? 1 : Infinity)
      else if (x < 0.88) say()
      else if (x < 0.9) {
        if (setup.phone) (rnd() < 0.9 ? phoneSays : phoneStops)()
      } else if (x < 0.96) click(exactly)
      else if (x < 0.975) stop()
      else if (x < 0.979) goOn()
      exactly = false
      const ms = model.at === 'compacting' && rnd() < 0.3 ? 400 : rnd() * 10
      // And the window hears of it soon.
      late = model.out.length ? late + ms : 0
      if (late > 60) {
        await deliver(Infinity)
        late = 0
      }
      await pass(ms)
      // Outside of a compaction Pi shows soon what it took out.
      inHand = model.hand.length && model.at !== 'compacting' ? inHand + ms : 0
      if (inHand > 60) {
        while (model.hand.length && model.at !== 'compacting') model.step()
        await deliver(Infinity)
        inHand = 0
      }
    }
    await rest(rnd() < 0.4)
    check(`rest ${phase}`)
  }
  if (!wrong.length && rnd() < 0.5) {
    for (let i = rnd() * 20; i > 0; i--) {
      const x = rnd()
      if (x < 0.4) model.step()
      else if (x < 0.6) say()
      else if (x < 0.65) click(false)
      else if (x < 0.7) stop()
      else take(1)
      await pass(1)
    }
    log.push('Pi ends')
    over = true
    model.leave()
    while (model.out.length) await deliver(Infinity)
    for (const { answer } of line.splice(0)) answer({ ok: false, error: 'Pi is not running.' })
    gone = true
    exit(key, { code: 1, stderrTail: 'boom' })
    await pass(2000)
    // The window gives back only its own.
    clicked.push(...model.phones.filter((m) => !model.conversation.includes(m)).map((m) => ({ text: m.text })))
    if (doing) wrong.push('something still waits for a Pi that ended')
    check('the end')
  }
  offDropped()
  off()
  st().dropSession(key)
  return { wrong, open: model.open, messages: sent.length, log }
}

describe('against a model of Pi', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  // The renderer's types know no process.
  const { env, stdout } = (globalThis as unknown as { process: { env: Record<string, string | undefined>; stdout: { write(s: string): void } } }).process
  const from = Number(env.OPM_WAITING_SEED ?? 1)
  const runs = Number(env.OPM_WAITING_RUNS ?? 100)

  // The seeds are of rare cases that the runs from 1 on don't meet: each fails without one part of the store or its account.
  it.each<[string, Setup, number[]?]>([
    ['the same text, each with a photo', { texts: ['look'], photos: 1, big: 0 }, [8605]],
    ['only photos', { texts: [''], photos: 1, big: 0 }, [23699]],
    ['the same text and no photos', { texts: ['look'], photos: 0, big: 0 }, [49103, 56554, 417772]],
    ['photos that Pi makes smaller', { texts: ['', '', 'look'], photos: 0.7, big: 1 }, [230455, 530017, 559136]],
    ['all of it, and a phone', { texts: ['', 'look', 'look', 'a', 'b'], photos: 0.5, big: 0.4, phone: true }, [31264, 657628]],
    ['all of it, when runs also fail as Pi takes a message up', { texts: ['', 'look', 'look', 'a', 'b'], photos: 0.5, big: 0.4, fails: 0.1 }, [404953, 419733]]
  ])('%s: at rest every message is in one place, with its photos, and the chips are what waits', async (what, setup, found = []) => {
    let messages = 0
    let open = 0
    const bad: string[] = []
    const seeds = Array.from({ length: runs }, (_, i) => from + i)
    if (!env.OPM_WAITING_RUNS) seeds.unshift(...found)
    for (const seed of seeds) {
      const r = await play(seed, setup)
      messages += r.messages
      if (r.open && r.wrong.length) open++
      if (r.open || !r.wrong.length) continue
      if (env.OPM_WAITING_LOG) stdout.write(`${r.log.join('\n')}\n`)
      bad.push(`seed ${seed}: ${r.wrong.join('; ')}`)
      if (!env.OPM_WAITING_RUNS || env.OPM_WAITING_LOG) break
    }
    if (env.OPM_WAITING_RUNS) stdout.write(`${what}: ${runs} runs, ${messages} messages, ${open} runs where Pi leaves it open, ${bad.length} wrong\n`)
    expect(bad.slice(0, 12)).toEqual([])
  }, 3_600_000)
})
