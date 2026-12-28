// What became of each message sent to one Pi (ARCHITECTURE.md v15), worked out from the commands written to it, its
// answers and its events, in the order they went over the line. Checked against Pi 1.8.0:
//
// - Pi keeps two queues, and takes from the front: steering between turns, a follow-up only when no steering waits. It
//   takes a message out before it shows it (message_start), and a clear_queue in between hands the text back although the
//   message still comes. So a cleared message has its last word only once Pi can't be taking it up any more.
// - `queue_update` tells the texts. A message that starts takes the first equal text off that list, steering first, also
//   when it is another message with the same text. So the list says what came in, and never which message went.
// - A Pi that ends in the middle of a run ends it as an abort does, and that can take up what waits. It says no more then.
// - A photo over the model's size is made smaller as it is taken up, and a line about it is added to the text.
//
// Where more than one waiting message fits what Pi shows, each possibility is kept as a `World` until later events leave
// one; what they still disagree about once a message is in no queue any more is `unknown`.
import { createHash } from 'node:crypto'
import type { PiEvent, RpcCommandInput, RpcResult } from '../../shared/ipc'
import type { RemoteFate } from '../../shared/remote'
import { MOVES } from '../pi/moves'
import { contentText } from './projection'

export type LastWord = Exclude<RemoteFate, 'waiting'>
type Kind = 'steering' | 'followUp'
const KINDS: readonly Kind[] = ['steering', 'followUp']

interface Message<T> {
  text: string
  /** One hash for each photo; undefined when it isn't known what was sent. */
  photos?: string[]
  /** As they were sent; only for one that is nobody's, to put it back. */
  images?: unknown
  /** Whose it is. Only those are told of. */
  tag?: T
  kind: Kind
  /** Its place among all that came into the queues, and the count of turns then. */
  seq: number
  turn: number
  /** Taken out of the queue, and by which clear: Pi may still show it, or the window may send it again. */
  clear?: number
  showable?: boolean
  resendable?: boolean
  last?: LastWord
}

/** One way it can have gone. A message is in one of these places in every world, until it has its last word. */
interface World<T> {
  queue: Record<Kind, Message<T>[]>
  cleared: Message<T>[]
  ended: Map<Message<T>, LastWord>
}

interface Underway<T> {
  cmd: RpcCommandInput
  message?: Message<T>
  /** Pi's queue has it. */
  queued?: boolean
  /** Of a clear_queue: the last message that had come in when the list was last empty. */
  upTo?: number
}

/** The window's clear_queue: a Stop, when an abort follows, or the removal of one message, when it sends the rest again. */
interface Removal<T> {
  cmd: RpcCommandInput
  rest: Message<T>[]
  /** What the window sent last: the clear, or a message again. It sends the next one when Pi has answered. */
  own: RpcCommandInput
  /** Pi has answered that. */
  answered: boolean
  /** It has sent one again. */
  again?: boolean
  /** The one it took out was passed by. */
  passed?: boolean
  /** Another was not done when it began, and may still go on: only time ends this one. */
  overtook: boolean
  timer?: NodeJS.Timeout
  limit?: NodeJS.Timeout
  over: Promise<void>
  /** `word`: on those it has not sent again. */
  end(word: LastWord): void
}

export interface PiQueueDeps<T> {
  /** The last word on a copy of this message. */
  ended(tag: T, word: LastWord): void
  /** The window sent this message again: one more copy, which gets a last word of its own. */
  again(tag: T): void
  /** How long the window may take between Pi's answer and what it sends next; three times that for all of it. */
  resendMs?: number
}

const RESEND_MS = 1000
const MAX_WORLDS = 64
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [])
const photosIn = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap((b) => (isObj(b) && b.type === 'image' && typeof b.data === 'string' ? [createHash('sha256').update(b.data).digest('base64')] : [])) : []
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
/** The queue a message goes to while Pi works; undefined for one that only starts a run. */
const kindOf = (cmd: RpcCommandInput): Kind | undefined => {
  if (cmd.type === 'steer' || (cmd.type === 'prompt' && cmd.streamingBehavior === 'steer')) return 'steering'
  return cmd.type === 'follow_up' || (cmd.type === 'prompt' && cmd.streamingBehavior === 'followUp') ? 'followUp' : undefined
}
/** The window sends a phone's message again as text only: one with photos isn't the message that was sent any more. */
const isPlain = <T>(m: Message<T>): m is Message<T> & { tag: T } => m.tag !== undefined && !m.last && !m.photos?.length
const isMessage = (cmd: RpcCommandInput): boolean => cmd.type === 'prompt' || kindOf(cmd) !== undefined

/** What Pi shows as it takes a message up. */
interface Shown {
  text: string
  photos: string[]
}
const OMITTED = '[Image omitted'

/** Whether `m` can be the message Pi shows. */
function fits(m: Message<unknown>, shown: Shown): boolean {
  const notes = shown.text === m.text ? '' : shown.text.startsWith(`${m.text}\n\n`) ? shown.text.slice(m.text.length + 2) : undefined
  if (notes === undefined) return false
  if (!m.photos) return notes === '' || shown.photos.length > 0
  if (!m.photos.length) return notes === '' && !shown.photos.length
  return shown.photos.length + notes.split(OMITTED).length - 1 === m.photos.length
}

export class PiQueue<T extends object> {
  private worlds: World<T>[] = [{ queue: { steering: [], followUp: [] }, cleared: [], ended: new Map() }]
  private underway: Underway<T>[] = []
  /** Pi answered `started`; its message is the next one Pi shows. */
  private starting?: Message<T>
  /** As Pi last told it. */
  private list: Record<Kind, string[]> = { steering: [], followUp: [] }
  /** Came into the queue with no command seen that fits: an extension's, or one that an extension changed. */
  private strangers: Message<T>[] = []
  private seq = 0
  private turn = 0
  private clears = 0
  /** Between turns, when Pi may have taken a message out of its queue that it hasn't shown. */
  private between = false
  /** Pi began the turn it is in. */
  private began = true
  private file?: string
  /** From a run's first event to its last. */
  private running = false
  private removal?: Removal<T>
  /** Clears after which the window sent another before it was done with the first: what it still sends again of those
   * can't be followed. */
  private overtaken = new WeakSet<RpcCommandInput>()
  /** The last removal ran out of time before the window had sent all of it again: that may still come. */
  private unfinished = false
  private handedOut = new WeakMap<RpcCommandInput, Message<T>[]>()
  /** Messages the window sent again, by the command. */
  private copies = new WeakMap<RpcCommandInput, T>()

  private resendMs: number

  constructor(private deps: PiQueueDeps<T>) {
    this.resendMs = deps.resendMs ?? RESEND_MS
  }

  /** While the window may be sending messages again that it took out of the queue: one that comes between would lose its
   * place, or be cleared by the Stop this may still turn out to be. */
  get removing(): Promise<void> | undefined {
    return this.removal?.over
  }

  /** Nothing waits, and nothing is on its way. */
  get empty(): boolean {
    return !this.underway.length && !this.starting && this.worlds.every((w) => !w.cleared.length && KINDS.every((k) => !w.queue[k].length))
  }

  /** The window is about to send this. */
  fromWindow(cmd: RpcCommandInput): void {
    if (cmd.type === 'clear_queue') {
      const old = this.removal
      // Done with the one before, but for a Stop's abort that may still come: then it has sent none again.
      const overtook = old ? !old.again || this.missing(old) === 'unknown' : this.unfinished
      if (old) {
        this.overtaken.add(old.cmd)
        old.end(this.missing(old))
      }
      let over: () => void = () => {}
      const removal: Removal<T> = {
        cmd,
        rest: [],
        own: cmd,
        answered: false,
        overtook,
        over: new Promise((r) => (over = r)),
        end: (word) => {
          clearTimeout(removal.timer)
          clearTimeout(removal.limit)
          if (this.removal === removal) this.removal = undefined
          for (const m of removal.rest) {
            if (word !== 'returned') this.last(m, word)
            m.resendable = false
          }
          this.settle()
          over()
        }
      }
      this.removal = removal
      return this.waitForWindow(removal)
    }
    const r = this.removal
    if (!r) return
    const kind = kindOf(cmd)
    if (kind === undefined) {
      // A Stop, when it comes right after the clear: nothing is sent again. But it may be that of an earlier clear.
      if (cmd.type === 'abort' && r.answered && !r.overtook) r.end(r.again ? 'unknown' : 'returned')
      return
    }
    // Its own go with the photos they had, a phone's as texts only, each once Pi has answered the one before; any other
    // message is a new one. After an earlier clear that may still go on, one can also be of that, with the same text: it
    // says nothing of those before it.
    if (!r.answered && !r.overtook) return
    const photos = photosIn(cmd.images)
    const at = r.rest.findIndex((m) => m.kind === kind && m.text === cmd.message && (!photos.length || (!m.tag && same(m.photos ?? [], photos))))
    // It leaves out one, so a message that would pass more is a new one as well, with the text of one that waits.
    if (at < 0 || (!r.overtook && at > (r.passed ? 0 : 1))) return
    if (at && !r.overtook) r.passed = true
    // Of several with this text, the last that can go on: Pi may be taking up those before it. The others move down.
    const its = photos.length ? [at] : r.rest.flatMap((m, i) => (m.kind === kind && m.text === cmd.message ? [i] : []))
    const one = Math.max(its.findLastIndex((i) => isPlain(r.rest[i])), 0)
    const m = r.rest[its[one]]
    for (let i = one; i > 0; i--) r.rest[its[i]] = r.rest[its[i - 1]]
    r.rest[at] = m
    if (isPlain(m)) {
      this.copies.set(cmd, m.tag)
      this.deps.again(m.tag)
    }
    for (const x of r.overtook ? r.rest.splice(at, 1) : r.rest.splice(0, at + 1)) x.resendable = false
    this.settle()
    if (!r.rest.length && !r.overtook) return r.end('returned')
    r.again = true
    r.own = cmd
    this.waitForWindow(r)
  }

  /** A command went to Pi. `tag`: whose message it is. */
  wrote(cmd: RpcCommandInput, tag?: T): void {
    const u: Underway<T> = { cmd }
    if (isMessage(cmd)) {
      const kind = kindOf(cmd)
      // Which photos matters only in the queue.
      const photos = kind && Array.isArray(cmd.images) ? photosIn(cmd.images) : []
      u.message = { text: typeof cmd.message === 'string' ? cmd.message : '', photos, images: tag ? undefined : cmd.images, tag: tag ?? this.copies.get(cmd), kind: kind ?? 'steering', seq: 0, turn: 0 }
    }
    this.underway.push(u)
    if (this.removal?.own === cmd) this.waitForWindow(this.removal, false)
  }

  /** Pi's answer. `ahead`: read before events that came earlier. */
  answered(cmd: RpcCommandInput, r: RpcResult<unknown>, ahead = false): void {
    const i = this.underway.findIndex((u) => u.cmd === cmd)
    const u = i < 0 ? undefined : this.underway.splice(i, 1)[0]
    const data = r.ok && isObj(r.data) ? r.data : {}
    if (u?.message) this.messageAnswered(u, u.message, r.ok, data.disposition)
    else if (cmd.type === 'clear_queue') this.cleared(cmd, r.ok ? { steering: strings(data.steering), followUp: strings(data.followUp) } : undefined, u?.upTo ?? this.seq)
    // Pi answers an abort once it is idle. If the run's end wasn't told before, Pi is on its way out and tells nothing.
    else if (cmd.type === 'abort' && r.ok && !this.running) this.nothingShows()
    else if (MOVES.has(cmd.type) && r.ok && data.cancelled !== true) {
      this.file = undefined
      this.between = false
      this.running = false
      this.left(0)
    } else if (cmd.type === 'get_state' && !ahead && typeof data.sessionFile === 'string') {
      // An extension can move Pi without a word; the conversation it left takes its queue along.
      if (this.file !== undefined && this.file !== data.sessionFile) this.left(typeof data.pendingMessageCount === 'number' ? data.pendingMessageCount : 0)
      this.file = data.sessionFile
    }
    if (!this.underway.some((x) => x.message)) this.strangers = []
    const removal = this.removal
    if (removal?.own !== cmd) return
    removal.limit ??= setTimeout(() => this.timeUp(removal), 3 * this.resendMs).unref()
    this.waitForWindow(removal)
  }

  private messageAnswered(u: Underway<T>, m: Message<T>, ok: boolean, disposition: unknown): void {
    if (u.queued) return
    if (!ok) return this.last(m, 'returned')
    // An extension dealt with it, and Pi won't see it.
    if (disposition === 'handled') return this.last(m, 'taken')
    if (disposition === 'started' || (disposition === undefined && !kindOf(u.cmd))) {
      if (this.starting) this.last(this.starting, 'unknown')
      this.starting = m
      return
    }
    // In the queue with another text: an extension changed it.
    const kind = kindOf(u.cmd)
    const its = this.strangers.filter((s) => s.kind === kind)
    if (its.length !== 1 || its[0].last || its[0].tag) return this.last(m, 'unknown')
    this.strangers = this.strangers.filter((s) => s !== its[0])
    its[0].tag = m.tag
  }

  event(e: PiEvent): void {
    switch (e.type) {
      case 'queue_update':
        return this.updated({ steering: strings(e.steering), followUp: strings(e.followUp) })
      case 'agent_start':
        this.running = true
        this.between = !this.starting // its message comes first, and only then the queue
        this.began = true
        return
      case 'turn_start':
        this.began = true
        return
      case 'turn_end':
      case 'agent_end':
        this.between = true
        this.began = false
        this.turn++
        return
      case 'agent_settled':
        this.running = false
        this.between = false
        if (this.starting) this.last(this.starting, 'returned')
        this.starting = undefined
        return this.nothingShows()
      case 'message_start': {
        const message = isObj(e.message) ? e.message : {}
        if (message.role === 'assistant') {
          if (this.between && !this.began) this.failed()
          this.between = false
          return this.nothingShows()
        }
        if (message.role === 'user') this.shown(message.content)
      }
    }
  }

  /** Pi ended. What it held stays out of the conversation, unless a run was going or about to: Pi can take it up on its way out. */
  end(): void {
    this.removal?.end('returned')
    const word = this.running || this.starting || this.underway.some((u) => u.cmd.type === 'prompt') ? 'unknown' : 'returned'
    for (const u of this.underway.splice(0)) if (u.message && !u.queued) this.last(u.message, word)
    this.left(0, word)
  }

  /** A phone's message waits, or is on its way. */
  get holdsTagged(): boolean {
    return this.underway.some((u) => u.message?.tag) || this.worlds.some((w) => KINDS.some((k) => w.queue[k].some((m) => m.tag)))
  }

  /** What puts back those this clear_queue takes out that are not a phone's, also before Pi's answer to it. One that Pi may have is among them: a text
   * twice is better than none. */
  others(cmd: RpcCommandInput): RpcCommandInput[] {
    return (this.handedOut.get(cmd) ?? this.before(cmd))
      .filter((m) => !m.tag && m.last !== 'taken')
      .map((m) => ({ type: m.kind === 'steering' ? 'steer' : 'follow_up', message: m.text, ...(m.images ? { images: m.images } : {}) }))
  }

  /** What this clear_queue, which Pi has not answered yet, will take out as far as is known. */
  private before(cmd: RpcCommandInput): Message<T>[] {
    const at = this.underway.findIndex((u) => u.cmd === cmd)
    const waits = new Set(this.worlds.flatMap((w) => KINDS.flatMap((k) => w.queue[k])))
    const onTheWay = this.underway.slice(0, Math.max(at, 0)).flatMap((u) => (u.message && !u.queued && kindOf(u.cmd) ? [u.message] : []))
    return [...[...waits].sort((a, b) => a.seq - b.seq), ...onTheWay]
  }

  /**
   * The messages that this clear_queue, answered with `texts`, kept out of the conversation, steering first; with the tag
   * of those that are `returned` for sure. One that may have been taken is among them: a text twice is better than none.
   * Undefined when the account doesn't fit what Pi answered.
   */
  handedBack(cmd: RpcCommandInput, texts: string[]): { text: string; tag?: T }[] | undefined {
    const all = [...(this.handedOut.get(cmd) ?? [])]
    const left = all.map((m) => m.text)
    for (const t of texts) {
      const i = left.indexOf(t)
      if (i < 0) return undefined
      left.splice(i, 1)
    }
    return all
      .filter((m) => m.last !== 'taken')
      .map((m) => (m.last === 'returned' ? { text: m.text, tag: m.tag } : { text: m.text }))
  }

  // ---- What Pi tells

  private updated(next: Record<Kind, string[]>): void {
    const was = this.list
    this.list = next
    if (!next.steering.length && !next.followUp.length) for (const u of this.underway) if (u.cmd.type === 'clear_queue') u.upTo = this.seq
    const added: [Kind, string][] = []
    // Pi tells the list only when it changed.
    let other = KINDS.every((k) => same(was[k], next[k])) && KINDS.some((k) => next[k].length > 0)
    for (const k of KINDS) {
      const [a, b] = [was[k], next[k]]
      if (!b.length || same(a, b)) continue
      if (b.length === a.length + 1 && same(a, b.slice(0, -1))) added.push([k, b[b.length - 1]])
      else if (b.length !== a.length - 1 || !a.some((_, i) => same(b, a.toSpliced(i, 1)))) other = true
    }
    if (other) {
      // Not the list it was: an extension moved Pi, and this is the new conversation's.
      this.left(0)
      this.list = next
      for (const k of KINDS) for (const text of next[k]) this.came(k, text)
      return
    }
    for (const [k, text] of added) this.came(k, text)
  }

  private came(kind: Kind, text: string): void {
    const its = this.underway.filter((u) => u.message && !u.queued && kindOf(u.cmd) === kind)
    // Pi puts the content of a skill or a template in place of its name.
    const u = its.find((x) => x.message?.text === text) ?? its.find((x) => x.message?.text.startsWith('/'))
    const m: Message<T> = u?.message ?? { text, kind, seq: 0, turn: 0 }
    if (u) u.queued = true
    else this.strangers.push(m)
    Object.assign(m, { text, kind, seq: ++this.seq, turn: this.turn })
    for (const w of this.worlds) w.queue[kind].push(m)
  }

  private cleared(cmd: RpcCommandInput, texts: Record<Kind, string[]> | undefined, upTo: number): void {
    const removal = this.removal?.cmd === cmd ? this.removal : undefined
    if (!texts) return removal?.end('returned')
    const out = new Set<Message<T>>()
    for (const w of this.worlds)
      for (const k of KINDS) {
        const gone = w.queue[k].filter((m) => m.seq <= upTo)
        w.queue[k] = w.queue[k].filter((m) => m.seq > upTo)
        w.cleared.push(...gone)
        for (const m of gone) out.add(m)
      }
    this.clears++
    const list = KINDS.flatMap((k) => [...out].filter((m) => m.kind === k).sort((a, b) => a.seq - b.seq))
    for (const m of list) {
      m.clear = this.clears
      m.showable = this.between
      // What the window sends now can be of either clear.
      if (this.overtaken.has(cmd) || removal?.overtook) this.last(m, 'unknown')
    }
    this.handedOut.set(cmd, list)
    if (removal) removal.rest = KINDS.flatMap((k) => this.listed(k, texts[k], this.plainLast(list.filter((m) => m.kind === k))))
    for (const m of list) m.resendable = removal?.rest.includes(m)
    this.settle()
  }

  /** What Pi lists: `its`, and among them texts that wait no more. A failed run took those with it, and the window sends
   * them again like the others. */
  private listed(kind: Kind, texts: string[], its: Message<T>[]): Message<T>[] {
    const left = [...its]
    const all: Message<T>[] = []
    // From the end: what a run took was first in the queue.
    for (const text of texts.toReversed()) {
      const i = left.findLastIndex((m) => m.text === text)
      all.unshift(i < 0 ? { text, kind, seq: 0, turn: 0 } : left[i])
      if (i >= 0) left.splice(i)
    }
    return all
  }

  /** Of those with the same text, the ones that can go on as the same message take the last places: the window takes out the
   * first with a text, and sends the others without a word of which they are. */
  private plainLast(list: Message<T>[]): Message<T>[] {
    const its = new Map<string, Message<T>[]>()
    for (const plain of [false, true]) for (const m of list) if (isPlain(m) === plain) its.set(m.text, [...(its.get(m.text) ?? []), m])
    return list.flatMap((m) => its.get(m.text)?.shift() ?? [])
  }

  /** The window is next, unless it still waits for an answer itself. Nobody else's commands count. */
  private waitForWindow(r: Removal<T>, isNext = true): void {
    clearTimeout(r.timer)
    r.answered = isNext
    if (isNext) r.timer = setTimeout(() => this.timeUp(r), this.resendMs).unref()
  }

  private timeUp(r: Removal<T>): void {
    const word = this.missing(r)
    this.unfinished = word === 'unknown'
    r.end(word)
  }

  /** The word on those the window has not sent again, if it may still go on: it takes out one, and any more can come yet. */
  private missing(r: Removal<T>): LastWord {
    return r.rest.length <= (r.passed ? 0 : 1) ? 'returned' : 'unknown'
  }

  /** What a clear took out can't be on its way into the conversation any more. */
  private nothingShows(): void {
    for (const w of this.worlds) for (const m of w.cleared) m.showable = false
    this.settle()
  }

  /** Pi went on in another conversation, or ended; the last `keep` that came are of the new one. `word`: on what it could still take up. */
  private left(keep: number, word: LastWord = 'returned'): void {
    if (this.starting && !keep) {
      this.last(this.starting, word)
      this.starting = undefined
    }
    const kept = keep > 0 ? new Set(this.worlds.flatMap((w) => KINDS.flatMap((k) => w.queue[k])).sort((a, b) => a.seq - b.seq).slice(-keep)) : new Set<Message<T>>()
    for (const w of this.worlds) {
      for (const m of [...w.cleared, ...w.queue.steering, ...w.queue.followUp]) if (!kept.has(m)) w.ended.set(m, word)
      w.cleared = []
      for (const k of KINDS) w.queue[k] = w.queue[k].filter((m) => kept.has(m))
    }
    this.list = { steering: this.worlds[0].queue.steering.map((m) => m.text), followUp: this.worlds[0].queue.followUp.map((m) => m.text) }
    this.settle()
  }

  // ---- Which message it is

  private shown(content: unknown): void {
    if (this.starting) {
      this.last(this.starting, 'taken')
      this.starting = undefined
      this.turn++ // steering that waits already comes before any follow-up
      this.between = true
      return
    }
    const shown: Shown = { text: contentText(content), photos: photosIn(content) }
    let found = this.worlds.flatMap((w) => this.next(w, shown).map((m) => ({ w, m, passed: [] as Message<T>[] })))
    if (!found.length) found = this.worlds.flatMap((w) => this.anywhere(w, shown).map((x) => ({ w, ...x })))
    if (!found.length) return // an extension's own message
    const exact = found.filter(({ m }) => shown.photos.length && m.photos && same(m.photos, shown.photos))
    this.worlds = (exact.length ? exact : found).map(({ w, m, passed }) => {
      const without = (list: Message<T>[]): Message<T>[] => list.filter((x) => x !== m && !passed.includes(x))
      const ended = new Map(w.ended).set(m, 'taken')
      for (const p of passed) ended.set(p, 'unknown')
      return { queue: { steering: without(w.queue.steering), followUp: without(w.queue.followUp) }, cleared: without(w.cleared), ended }
    })
    this.settle()
  }

  /** The messages Pi's own order lets come next. */
  private next(w: World<T>, shown: Shown): Message<T>[] {
    const showable = w.cleared.filter((m) => m.showable)
    const queues = [...new Set(showable.map((m) => m.clear))].map((n): World<T>['queue'] => {
      const its = showable.filter((m) => m.clear === n)
      return { steering: its.filter((m) => m.kind === 'steering'), followUp: its.filter((m) => m.kind === 'followUp') }
    })
    return [...queues, w.queue].flatMap(({ steering, followUp }) => {
      const first: Message<T>[] = steering.slice(0, 1)
      // Steering that was there when the turn ended would have gone first.
      if (followUp.length && !steering.some((m) => m.turn < this.turn)) first.push(followUp[0])
      return first.filter((m) => fits(m, shown))
    })
  }

  /** The run failed between two turns, and with it went what Pi had taken out of its queue by then, if it had: one, or
   * all that waited, as the owner set it. Pi still lists their texts, so the window may yet send them again. */
  private failed(): void {
    const waits = new Set(this.worlds.flatMap((w) => KINDS.flatMap((k) => w.queue[k])))
    if (waits.size > MAX_WORLDS) {
      for (const m of waits) this.last(m, 'unknown')
      return
    }
    this.worlds = this.worlds.flatMap((w) => {
      // Those that came since the turn ended may have come too late for it.
      const waited = (k: Kind): number => w.queue[k].filter((m) => m.turn < this.turn).length
      return KINDS.filter((k) => k === 'steering' || !waited('steering')).flatMap((k) => {
        const list = w.queue[k]
        const counts = list.map((_, i) => i + 1).filter((n) => n === 1 || n >= waited(k))
        return (k === 'steering' ? [0, ...counts] : counts).map((n) => {
          const ended = new Map(w.ended)
          for (const m of list.slice(0, n)) ended.set(m, 'unknown')
          return { queue: { steering: [...w.queue.steering], followUp: [...w.queue.followUp], [k]: list.slice(n) }, cleared: [...w.cleared], ended }
        })
      })
    })
  }

  /** For when no order explains it: the first with that text, and what became of those before it isn't known. */
  private anywhere(w: World<T>, shown: Shown): { m: Message<T>; passed: Message<T>[] }[] {
    return [w.cleared.filter((m) => m.showable), w.queue.steering, w.queue.followUp].flatMap((list) => {
      const i = list.findIndex((m) => fits(m, shown))
      return i < 0 ? [] : [{ m: list[i], passed: list.slice(0, i) }]
    })
  }

  /** Gives their last word to those that have one in every world, and leaves out worlds that are the same. */
  private settle(): void {
    for (const w of this.worlds) {
      for (const m of w.cleared) if (!m.showable && !m.resendable) w.ended.set(m, 'returned')
      w.cleared = w.cleared.filter((m) => !w.ended.has(m))
    }
    if (this.worlds.length > MAX_WORLDS) this.giveUp()
    // One copy or the other went, of a message the window sent again: that message is in the conversation either way.
    const taken = (w: World<T>): T[] => [...w.ended].flatMap(([m, word]) => (m.tag && word === 'taken' ? [m.tag] : []))
    const others = this.worlds.slice(1).map((w) => new Set(taken(w)))
    if (others.length) for (const tag of taken(this.worlds[0])) if (others.every((o) => o.has(tag))) this.deps.ended(tag, 'taken')
    for (const m of [...this.worlds[0].ended.keys()]) {
      const words = new Set(this.worlds.map((w) => w.ended.get(m)))
      if (words.has(undefined)) continue
      for (const w of this.worlds) w.ended.delete(m)
      const [word] = words
      this.last(m, words.size === 1 && word ? word : 'unknown')
    }
    if (this.worlds.length === 1) return
    const seen = new Set<string>()
    this.worlds = this.worlds.filter((w) => {
      const ids = (l: Message<T>[]): string => l.map((m) => m.seq).join()
      const as = [ids(w.queue.steering), ids(w.queue.followUp), ids(w.cleared), [...w.ended].map(([m, x]) => `${m.seq}${x}`).sort().join()].join('|')
      return !seen.has(as) && !!seen.add(as)
    })
  }

  /** Too many ways it can have gone: what they disagree about is unknown, and one of them goes on. */
  private giveUp(): void {
    const place = (w: World<T>, m: Message<T>): string => w.ended.get(m) ?? (w.cleared.includes(m) ? 'cleared' : 'queue')
    const [w, ...others] = this.worlds
    for (const m of [...w.ended.keys(), ...w.cleared, ...w.queue.steering, ...w.queue.followUp]) if (others.some((o) => place(o, m) !== place(w, m))) this.last(m, 'unknown')
    this.worlds = [w]
  }

  private last(m: Message<T>, word: LastWord): void {
    if (m.last) return
    m.last = word
    if (m.tag) this.deps.ended(m.tag, word)
  }
}
