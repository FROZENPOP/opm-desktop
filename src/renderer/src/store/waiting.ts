// The window's own account of what waits in Pi's queue. Pi tells only the texts, and gives only those back; of the
// messages this window sent, the window still has the rest: what was typed, and the photos. Main follows the same queue
// for the phones, and knows more of it (src/main/remote/pi-queue.ts).
//
// It follows the queue itself, not the list of texts that Pi tells. Pi 1.8.0 (agent-loop.js, agent-session.js) takes
// messages out in the order they came, right after a turn's end, and has them in hand until it shows them
// (message_start), which can be long when it compacts first. Its list names them until then, and then loses the first
// text that is the same, whichever message it was. So the list says only that something came, went or was cleared.
// Main passes Pi's events on at once and its answers a moment later: an answer can come after events that Pi wrote after
// it, never before those it wrote first. Answers keep their order among themselves. So until Pi answers, it is open which
// of the messages with the same text its list named, whether a run began with the prompt just sent, and which step was
// this window's clear; the account assumes the likely one and puts it right then.
import type { PiEvent } from '../../../shared/ipc'
import type { Draft } from '../features/chat/drafts'
import type { ImageContent, SessionState } from './types'

export type Kind = 'steering' | 'followUp'
const KINDS: readonly Kind[] = ['steering', 'followUp']
type Texts = SessionState['queue']

export interface Waiting {
  kind: Kind
  /** As Pi lists it: with the content of a skill or a template in place of its name. */
  text: string
  images?: ImageContent[]
  /** What was in the box, for one this window sent. */
  draft?: Draft
  /** Its place: Pi takes the lowest of a kind first. */
  n?: number
  /** Pi has it in hand: out of its queue, and not shown yet. */
  hand?: boolean
  /** The queue was cleared since: it is shown yet, or lost. */
  cleared?: boolean
  /** Pi's list has named it, or another's with the same text, since it was last sent. */
  listed?: boolean
  /** Pi showed this for it. */
  shown?: Shown
  /** Given back already, or removed: it doesn't come back in the box. */
  back?: boolean
  /** In no place any more, while Pi hasn't answered it: whether it is this one that is lost shows then. */
  lost?: boolean
}

interface Shown {
  text: string
  images: string[]
}

/** One time that the queue was cleared, by whomever. */
interface Wipe {
  /** What Pi's list named before that. */
  was: Texts
  /** What it took out of the queue and is nowhere else since. */
  got: Waiting[]
  /** Those of them that the list didn't name: nobody was handed those. */
  unnamed: Waiting[]
  /** Pi may have had one of them in hand. */
  unsure: boolean
  /** Whose it was, once that is known. */
  of?: Clear | 'another'
}
/** One clear_queue of this window. */
export interface Clear {
  /** The one that is removed with it: not to be sent again. */
  gone?: Waiting
  /** What it did, once Pi has answered. */
  wipe?: Wipe
  done?: boolean
  /** What waited in the conversation that this window sent it in, if Pi has gone on in another one since. */
  before?: Waiting[]
}
/** A prompt of this window. */
export interface Prompt {
  text: string
  images?: ImageContent[]
  /** Pi has answered that it starts a run on it. */
  taken?: boolean
  /** A run began before that answer, and its first message can be this one. */
  shown?: { s: Shown; struck?: Struck; when: Moment }
}
/** What was so when a message was shown. */
interface Moment {
  n: number
  /** Of these clears nothing could show any more. */
  over: Wipe[]
}
interface Struck {
  text: string
  /** The list, if nothing else was in it. */
  last?: Texts
  n: number
  /** What Pi had in hand. */
  hand: Waiting[]
}

/** How long after the last step between two answers Pi may still show a message that it has taken out of its queue. */
export const NEAR_MS = 250
/** And at most for one removal: main counts what comes later than a second as new messages. */
const LIMIT_MS = 700

const contentOf = (content: unknown): Shown => {
  if (typeof content === 'string') return { text: content, images: [] }
  const blocks = (Array.isArray(content) ? content : []) as { type?: string; text?: string; data?: string }[]
  return {
    text: blocks.flatMap((b) => (b.type === 'text' ? [b.text ?? ''] : [])).join(''),
    images: blocks.flatMap((b) => (b.type === 'image' ? [b.data ?? ''] : []))
  }
}
const says = (s: Shown, text: string): boolean => s.text === text || s.text.startsWith(`${text}\n\n[Image`)
/** How sure it is that Pi shows `w`: 0 not at all, 1 it can be, 2 one of its photos is there, 3 all of them. Pi writes a
 * line about each photo that it makes smaller, turns into another format or leaves out; all others stay as they are. */
const fits = (w: Waiting, s: Shown): number => {
  if (!says(s, w.text)) return 0
  if (!w.draft && !w.images) return s.images.length ? 1 : 3 // another's: its photos aren't known
  const of = w.images ?? []
  const notes = s.text === w.text ? [] : s.text.slice(w.text.length + 2).split('\n')
  if (of.length !== s.images.length + notes.filter((t) => t.startsWith('[Image omitted')).length) return 0
  const known = of.filter((x) => s.images.includes(x.data)).length
  return known < of.length - notes.length ? 0 : known === of.length ? 3 : known ? 2 : 1
}
/** The first one with the highest score, if that isn't 0. */
const best = <X>(list: X[], score: (x: X) => number): X | undefined => {
  const top = Math.max(0, ...list.map(score))
  return top ? list.find((x) => score(x) === top) : undefined
}
const asWaiting = (p: Prompt): Waiting => ({ kind: 'steering', text: p.text, images: p.images, draft: { text: p.text, attachments: [] } })
const without = (list: Waiting[], ...gone: (Waiting | undefined)[]): Waiting[] => list.filter((w) => !gone.includes(w))
const inOrder = (list: Waiting[]): Waiting[] => list.toSorted((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.n ?? 0) - (b.n ?? 0))
const count = (t: Texts): number => t.steering.length + t.followUp.length
const same = (a: Texts, b: Texts): boolean => KINDS.every((k) => a[k].length === b[k].length && a[k].every((t, i) => t === b[k][i]))
const one = (t: Texts): string => [...t.steering, ...t.followUp][0]
const EMPTY: Texts = { steering: [], followUp: [] }

export class WaitingLine {
  /** What waits, and what Pi has in hand. */
  private all: Waiting[] = []
  /** Pi's list as it last told it. */
  private list: Texts = EMPTY
  /** Left that list, because Pi shows a message with this text next. `last`: or by a clear, as nothing else was in it;
   * then with all that waited until `n`. */
  private struck?: Struck
  /** The strikes of that kind since this window sent a clear, the last first: Pi's answer may still say that one was the
   * clear. */
  private passed: Struck[] = []
  /** Messages of this window that Pi hasn't answered. Its list names them before that. */
  private sending: Waiting[] = []
  /** The one that Pi hasn't answered. This window sends nothing for the queue meanwhile. */
  private clearing?: Clear
  /** Those of which something can still be shown, or is still to be sent again or given back. */
  private wipes: Wipe[] = []
  private count = 0
  /** Pi takes everything that waits at once, by its own setting. */
  private atOnce: Record<Kind, boolean> = { steering: false, followUp: false }
  /** The last step between two answers, ms; undefined while Pi answers, and at rest. Not known yet counts as one. */
  private near: number | undefined = Date.now()
  /** Between two answers: what Pi has in hand is known. */
  private known = false
  private compacting = false
  /** Prompts of this window that Pi hasn't started on. */
  private prompts = new Set<Prompt>()
  /** The next message shown can be a prompt, not one that waited: `sure` is that it is one, `known` is that this window
   * has heard which. */
  private first?: { sure: boolean; known: boolean; n: number }
  private retry = false
  /** `count` when the last run ended: what came until then is taken up before Pi rests. */
  private ended = 0
  /** What Pi showed since it last rested, and was taken for another's. */
  private strangers: Shown[] = []
  private wake?: () => void

  /** What the window shows as waiting. */
  get waiting(): Waiting[] {
    return inOrder(without(this.all, this.taking))
  }
  get texts(): Texts {
    const of = (kind: Kind): string[] => this.waiting.filter((w) => w.kind === kind).map((w) => w.text)
    return { steering: of('steering'), followUp: of('followUp') }
  }
  /** All that isn't in the conversation yet, but for one that is being removed. */
  get held(): Waiting[] {
    return inOrder(without(this.all, this.clearing?.gone))
  }

  modes(steering: unknown, followUp: unknown): void {
    this.atOnce = { steering: steering === 'all', followUp: followUp === 'all' }
  }

  /** This window is about to send a prompt. */
  prompt(p: Prompt): void {
    this.prompts.add(p)
  }
  /** Pi has answered that: whether it starts a run on it. */
  prompted(p: Prompt, taken: boolean): void {
    p.taken = true
    if (!taken || p.shown || this.first) this.prompts.delete(p)
    if (taken) {
      if (this.first && !p.shown) this.first = { ...this.first, sure: true, known: true }
      return
    }
    if (this.first && !this.first.sure && !this.unanswered.length) {
      this.goesOn(true, this.first.n)
      if (this.struck) this.struck.hand = this.hand // it had taken that by then
      this.first = undefined
    }
    if (!p.shown) return
    // It was another prompt, or one that waited, with the same text.
    const { s, struck, when } = p.shown
    const next = this.unanswered.find((x) => fits(asWaiting(x), s))
    if (next) return void (next.shown = p.shown)
    const now = this.struck
    this.struck = struck
    this.shown(s, when)
    this.struck = now
  }
  private get unanswered(): Prompt[] {
    return [...this.prompts].filter((p) => !p.taken && !p.shown)
  }
  /** What this window has sent and Pi hasn't answered goes to the conversation that Pi has gone on in. */
  goOnIn(next: WaitingLine): void {
    next.near = undefined // there Pi rests at first
    next.atOnce = this.atOnce
    for (const w of this.sending) {
      if (w.lost) continue
      if (w.listed) this.another(w)
      w.listed = undefined
    }
    next.sending.push(...this.sending.splice(0))
    this.all = [...this.all, ...this.wipes.flatMap((x) => (x.of ? [] : x.unnamed))]
    if (this.clearing) {
      this.clearing.before = inOrder(this.all)
      next.clearing = this.clearing
    }
    for (const p of this.prompts) if (!p.taken) next.prompts.add(p)
  }
  /** Whether `texts` can be what Pi's list is next, if `next` has asked nothing of the queue. */
  goesOnAs(texts: Texts, next: WaitingLine): boolean {
    if (next.sending.length || next.clearing) return false
    const [was, now] = [this.list, texts].map((t) => [...t.steering, '\n', ...t.followUp])
    if (!count(this.list)) return false
    if (!count(texts)) return true
    if (now.length === was.length + 1) return now.some((_, i) => now.toSpliced(i, 1).every((t, j) => t === was[j]))
    return now.length === was.length - 1 && this.near !== undefined && was.some((_, i) => was.toSpliced(i, 1).every((t, j) => t === now[j]))
  }
  /** This window is about to send `w`. */
  send(w: Waiting): void {
    w.listed = w.shown = w.lost = undefined
    w.images ??= [] // another's goes without its photos
    this.sending.push(w)
  }
  /** Pi has answered that. The list has named it by then, if it is in the queue. Resolves as `event` does. */
  sent(w: Waiting, queued: boolean): Waiting[] {
    if (!this.sending.includes(w)) return [] // it never went to Pi
    const other = this.answered(w, queued)
    const lost = queued ? w : other
    return lost?.lost && !lost.back ? [lost] : []
  }
  /** Resolves to another's that has its place now. */
  private answered(w: Waiting, queued: boolean): Waiting | undefined {
    const later = this.sending.slice(this.sending.indexOf(w) + 1).filter((x) => x.kind === w.kind && x.text === w.text)
    this.sending = without(this.sending, w)
    if (!queued) {
      // What the list named was the next one of this window, with the same text; or another's.
      if (!w.listed) return undefined
      for (const x of later) if (!x.shown && !(w.shown && !fits(x, w.shown)) && this.pass(w, x)) return undefined
      const to: Waiting = { kind: w.kind, text: w.text }
      this.pass(w, to)
      return to
    }
    const its = inOrder(this.all).filter((x) => x.kind === w.kind)
    if (!w.listed) {
      // In the queue with another text: an extension changed it.
      const last = its.at(-1)
      if (last && !last.draft) this.all = this.all.map((x) => (x === last ? this.fresh(w, x.text, x.n) : x))
      return undefined
    }
    // The last that came in is this one: the one before it with the same text was another's.
    const next = Math.min(...later.map((x) => (x.listed ? (x.n ?? Infinity) : Infinity)))
    const last = its.findLast((x) => !x.draft && x.text === w.text && x.n! > w.n! && x.n! < next)
    // But a clear that was sent after it came after it.
    if (last && !(this.clearing && !this.all.includes(w))) this.pass(last, w)
    return undefined
  }
  /** `to` takes the place of `w`, and `w` that of `to`. Without `to` it is another's; if `to` has none yet, `w` is left without.
   * Resolves to whether that settles it: nobody is left whose place is another's. */
  private pass(w: Waiting, to: Waiting = { kind: w.kind, text: w.text }): boolean {
    const had = to.listed === true
    if (!had) this.takeOut(to)
    const place = (y: Waiting): Partial<Waiting> => ({ n: y.n, hand: y.hand, cleared: y.cleared, back: y.back, lost: y.lost, shown: y.shown })
    const [a, b] = [place(w), place(to)]
    const other = (y: Waiting): Waiting => (y === w ? to : had && y === to ? w : y)
    this.all = this.all.map(other)
    for (const x of this.wipes) {
      x.got = x.got.map(other)
      x.unnamed = x.unnamed.map(other)
    }
    for (const c of new Set([this.clearing, ...this.wipes.map((x) => x.of)])) if (typeof c === 'object' && c.gone) c.gone = other(c.gone)
    Object.assign(to, a, { listed: true })
    Object.assign(w, b, { listed: had })
    return !had
  }
  /** What the list named was another's with the same text. */
  private another(w: Waiting): void {
    this.pass(w)
  }
  private fresh(w: Waiting, text: string, n = ++this.count): Waiting {
    this.takeOut(w)
    return Object.assign(w, { text, n, hand: undefined, cleared: undefined })
  }
  private takeOut(w?: Waiting): void {
    for (const x of this.wipes) x.got = without(x.got, w)
  }
  private claim(kind: Kind, text: string): Waiting {
    const its = this.sending.filter((w) => w.kind === kind && !this.all.includes(w))
    const w = its.find((x) => x.text === text && !x.listed) ?? its.find((x) => x.text === text) ?? its.find((x) => x.text.startsWith('/'))
    if (w?.listed) this.another(w) // the one that was cleared was
    if (w) Object.assign(w, { listed: true, shown: undefined })
    return this.fresh(w ?? { kind, text }, text)
  }

  /** The message the window shows at this place of its list. */
  at(kind: Kind, index: number, text: string): Waiting | undefined {
    const its = this.waiting.filter((w) => w.kind === kind)
    return its[index]?.text === text ? its[index] : its.find((w) => w.text === text)
  }

  // ---- Pi's word

  /** Pi's list as it is now. Resolves to messages that are lost with this, as `event` does. */
  listed(texts: Texts): Waiting[] {
    const was = this.list
    const lost: Waiting[] = []
    this.list = texts
    if (!count(texts)) {
      // A strike leaves none only of one, only between two answers, and only once until that message shows.
      const strikes = this.near !== undefined && !this.compacting && !this.struck
      if (count(was) !== 1 || !strikes) return this.wiped(was)
      this.struck = { text: one(was), last: was, n: this.count, hand: this.hand }
      return []
    }
    const [kind, other]: Kind[] = was.steering.join('\0') === texts.steering.join('\0') && was.steering.length === texts.steering.length ? ['followUp', 'steering'] : ['steering', 'followUp']
    const [a, b] = [was[kind], texts[kind]]
    const still = was[other].length === texts[other].length && was[other].every((t, i) => t === texts[other][i])
    const begins = (long: string[], short: string[]): boolean => short.every((t, i) => t === long[i])
    if (still && b.length === a.length + 1 && begins(b, a)) {
      const w = this.claim(kind, b.at(-1)!)
      this.all = [...this.all, w]
    } else if (still && b.length === a.length - 1) {
      const i = a.findIndex((t, i) => t !== b[i])
      // Each strike is followed by its message, so the one before this was a clear.
      if (this.struck?.last) lost.push(...this.wipedThen())
      this.taken()
      this.struck = { text: a[i], n: this.count, hand: this.hand }
    } else if (!still || a.length !== b.length || !begins(a, b)) {
      // Several steps at once, or not from the start: by the texts alone.
      this.byTexts(texts)
    }
    return lost
  }
  private byTexts(texts: Texts): void {
    this.taken()
    this.all = KINDS.flatMap((k) => match(inOrder(this.all).filter((w) => w.kind === k), texts[k], (text) => this.claim(k, text)))
  }
  /** What was struck has been shown, though this window didn't see it. */
  private taken(): void {
    this.all = without(this.all, this.taking)
    this.struck = undefined
  }
  private get hand(): Waiting[] {
    return this.all.filter((w) => w.hand)
  }
  /** What Pi shows next, by its list. */
  private get taking(): Waiting | undefined {
    const { struck } = this
    const its = struck ? inOrder(this.all).filter((w) => w.text === struck.text && (w.n ?? 0) <= struck.n) : []
    return its.find((w) => w.hand) ?? its[0]
  }

  /** The queue is empty now, but for what Pi has in hand. `was`: what its list named. */
  private wiped(was: Texts): Waiting[] {
    // Struck just before: Pi has that one in hand, or one with the same text that was cleared before it.
    const next = this.taking
    if (next && !this.wipes.some((x) => x.unsure && x.got.some((w) => w.text === next.text))) next.hand = true
    const rest = inOrder(this.all).filter((w) => !w.hand)
    this.all = this.all.filter((w) => w.hand)
    for (const w of this.all) w.cleared = true
    this.list = EMPTY
    // Pi's list can lack some of them, and name one that it lost.
    const names = [...was.steering, ...was.followUp]
    for (const w of this.all) if (w !== next && names.includes(w.text)) names.splice(names.indexOf(w.text), 1)
    const unnamed = rest.toReversed().filter((w) => {
      const i = names.indexOf(w.text)
      if (i >= 0) names.splice(i, 1)
      return i < 0
    })
    this.wipes.push({ was, got: rest, unnamed, unsure: this.near !== undefined && !this.known && !this.compacting })
    return this.clearing ? [] : this.others()
  }
  /** These clears weren't this window's: whose they were was handed the texts. Resolves to those it wasn't. */
  private others(wipes = this.wipes): Waiting[] {
    return wipes.flatMap((x) => {
      if (x.of) return []
      x.of = 'another'
      return x.unnamed.filter((w) => x.got.includes(w))
    })
  }

  /** It was no strike, but a clear. */
  private wipedThen(): Waiting[] {
    const { last = EMPTY, n } = this.struck!
    this.struck = undefined
    const later = this.all.filter((w) => (w.n ?? 0) > n)
    const list = this.list
    this.all = without(this.all, ...later)
    const lost = this.wiped(last)
    this.all = [...this.all, ...later]
    this.list = list
    return lost
  }

  /** Resolves to messages that Pi had taken out of its queue and then lost: they are in no place any more. */
  event(e: PiEvent): Waiting[] {
    const lost: Waiting[] = []
    const message = (e as { message?: { role?: string; content?: unknown; stopReason?: string } }).message
    const user = e.type === 'message_start' && message?.role === 'user'
    const step = ['message_start', 'turn_end', 'turn_start', 'agent_start', 'agent_end', 'agent_settled', 'compaction_start'].includes(e.type)
    if (this.struck && step && !user) {
      // Nothing was shown for it.
      if (this.struck.last) lost.push(...this.wipedThen())
      else this.taken()
    }
    const now = Date.now()
    switch (e.type) {
      case 'queue_update':
        return this.listed(e as unknown as Texts)
      case 'turn_end': {
        // Right after this Pi takes what comes next out of its queue; not after a run that failed or was stopped.
        const tools = 'toolResults' in e && Array.isArray(e.toolResults) && e.toolResults.length > 0
        this.known = !['error', 'aborted'].includes(message?.stopReason ?? '') && this.takes(!tools)
        this.near = now
        break
      }
      case 'compaction_start':
        this.compacting = true
        this.near ??= now
        break
      case 'compaction_end':
        this.compacting = false
        this.retry ||= (e as { willRetry?: boolean }).willRetry === true
        this.near = now
        break
      case 'agent_end':
        // It ended without taking them after all.
        lost.push(...this.dropHand(false))
        this.known = false
        this.near = now
        this.ended = this.count
        this.retry = (e as { willRetry?: boolean }).willRetry === true
        break
      case 'agent_start': {
        const mine = [...this.prompts].find((p) => p.taken)
        if (mine) this.prompts.delete(mine)
        const sure = mine !== undefined || !this.all.length
        this.first = !this.retry && (sure || this.unanswered.length) ? { sure, known: mine !== undefined, n: this.count } : undefined
        this.compacting = false
        for (const x of this.wipes) x.unsure = false // it takes messages for a run only as it begins
        this.known = false
        if (!this.first) this.goesOn(!this.retry)
        this.retry = false
        this.near = now
        break
      }
      case 'turn_start':
        this.compacting = false
        this.near = now
        break
      case 'agent_settled': {
        lost.push(...this.rest())
        this.strangers = []
        // Pi rests only once its queue is empty, unless it was stopped.
        if ((e as { aborted?: boolean }).aborted !== false) break
        const over = this.all.filter((w) => (w.n ?? 0) <= this.ended)
        this.all = without(this.all, ...over)
        lost.push(...over)
        break
      }
      case 'message_start':
        // It shows all that it took before it answers, unless making room or the like failed.
        if (message?.role === 'assistant') lost.push(...this.rest(['error', 'aborted'].includes(message.stopReason ?? '')))
        if (user) {
          const s = contentOf(message.content)
          if (this.struck?.last && !says(s, this.struck.text)) lost.push(...this.wipedThen())
          this.shown(s)
        }
    }
    return this.inNoPlace(lost).filter((w) => w !== this.clearing?.gone)
  }
  /** Those of them that are to be given back now. */
  private inNoPlace(lost: Waiting[]): Waiting[] {
    for (const w of lost) if (this.sending.includes(w)) w.lost = true
    return lost.filter((w) => !w.back && !w.lost)
  }

  /** Pi takes what comes next, a follow-up only if `followUps`. Whether there is any. */
  private takes(followUps: boolean, n = Infinity): boolean {
    const [steering, later] = KINDS.map((k) => inOrder(this.all).filter((w) => w.kind === k && !w.cleared && (w.n ?? 0) <= n))
    const from = steering.length || !followUps ? steering : later
    const next = this.atOnce[steering.length ? 'steering' : 'followUp'] ? from : from.slice(0, 1)
    for (const w of next) w.hand = true
    return next.length > 0
  }
  /** A run began with what waited, not with a prompt: Pi has taken that just before. After a follow-up it looks for
   * steering once more. */
  private goesOn(followUps: boolean, n?: number): void {
    this.known = this.takes(followUps, n) && this.hand.some((w) => w.kind === 'steering')
  }
  /** What Pi had in hand wasn't shown. `lost`: it did take them. Resolves to those that are in no place now. */
  private dropHand(lost: boolean): Waiting[] {
    const gone = this.all.filter((w) => w.hand && (lost || w.cleared))
    this.all = without(this.all, ...gone)
    for (const w of this.all) w.hand = undefined
    return gone
  }
  private tidy(): void {
    this.wipes = this.wipes.filter((x) => x.unsure || !x.of || (x.of !== 'another' && !x.of.done))
  }
  /** Pi answers, or rests: nothing that it took out before this can still show. */
  private rest(failed = false): Waiting[] {
    this.near = undefined
    this.known = false
    this.compacting = false
    this.first = undefined
    for (const x of this.wipes) x.unsure = false
    for (const p of this.prompts) if (p.taken) this.prompts.delete(p)
    this.tidy()
    this.wake?.()
    return this.dropHand(failed)
  }

  /** Pi shows a message: the photos say which, else the order in which it takes them. */
  private shown(s: Shown, when: Moment = { n: Infinity, over: this.wipes.filter((x) => !x.unsure) }): void {
    if (this.near !== undefined) this.near = Date.now()
    const { struck, taking: no, first } = this
    this.struck = undefined
    this.first = undefined
    if (struck?.last && this.clearing) this.passed.unshift(struck)
    if (first?.known) return
    // The first of a run waited when that began.
    const now = { ...when, n: Math.min(when.n, first?.n ?? this.count) }
    const prompt = first && best(this.unanswered, (p) => fits(asWaiting(p), s))
    if (first?.sure) {
      if (prompt) prompt.shown = { s, struck, when: now }
      return
    }
    const sure = (w: Waiting): boolean => !!w.images?.length && fits(w, s) === 3
    // What was cleared first was in its hands first.
    const old = this.wipes.flatMap((x) => inOrder(x.got).filter((w) => !when.over.includes(x) || (sure(w) && !this.sending.includes(w))))
    // If this can't be the one that comes next, the place of that is one's that was sent later: Pi refuses it.
    const open = !prompt && !old.some((w) => fits(w, s)) && no && !no.cleared && this.sending.includes(no) && !fits(no, s)
    const yes = open && this.sending.slice(this.sending.indexOf(no) + 1).find((w) => w.kind === no.kind && w.text === no.text && fits(w, s))
    if (yes) this.pass(no, yes)
    const all = [...old, ...inOrder(this.all)]
    const its = [...all.filter((w) => w.hand), ...all.filter((w) => !w.hand)].filter((w) => fits(w, s) > 0 && (sure(w) || (w.n ?? 0) <= Math.min(struck?.n ?? Infinity, now.n)))
    const w = best(its, (x) => fits(x, s))
    if (prompt && (!w || fits(asWaiting(prompt), s) >= fits(w, s))) return void (prompt.shown = { s, struck, when: now })
    // It can be another's that has the text of one still on its way; or this one was shown before, and taken for another's.
    const taken = (x: Waiting): boolean => this.sending.includes(x) || this.strangers.some((y) => fits(x, y))
    const theirs = w ? undefined : inOrder(this.all).find((x) => x.text === struck?.text && taken(x))
    if (w && !w.draft) this.shownTheirs(w, s)
    this.all = without(this.all, w, theirs)
    this.takeOut(w)
    // Or one that the list was not known to name: then what it was taken to name comes later, or not at all.
    const late = w ? undefined : this.sending.find((x) => !x.listed && sure(x))
    if (late) late.listed = true
    for (const x of [w, late, theirs]) if (x) x.shown = s
    // It took another than the one it seemed to.
    if (w && !w.hand) for (const x of this.all) if (!x.cleared) x.hand = undefined
  }

  /** Another's was shown. Pi takes the first: those before it with the same text come after it. */
  private shownTheirs(w: Waiting, s: Shown): void {
    this.strangers.push(s)
    const its = inOrder(this.all).filter((x) => x.kind === w.kind && x.text === w.text && x.n! <= w.n!)
    const n = its.map((x) => x.n)
    its.forEach((x, i) => (x.n = n[i + 1] ?? x.n))
  }

  // ---- The window's own clear_queue

  /** About to be sent. */
  clear(gone?: Waiting): Clear {
    const c: Clear = { gone }
    this.clearing = c
    return c
  }
  /** Pi's answer to it: the texts that its list named, or undefined if it gave none. Resolves as `event` does. */
  cleared(c: Clear, texts?: Texts): Waiting[] {
    const its = (): Wipe | undefined => this.wipes.find((x) => !x.of && (!texts || same(x.was, texts)))
    // It was what seemed to be a strike.
    const by = (struck?: Struck): Wipe | undefined => {
      if (!struck?.last || !texts || !same(struck.last, texts)) return undefined
      const now = this.struck === struck ? undefined : this.struck
      // Then Pi can't have taken any of them since.
      for (const w of this.all) if ((w.n ?? 0) <= struck.n && !struck.hand.includes(w)) w.hand = undefined
      this.struck = struck
      this.wipedThen()
      this.struck = now
      return its()
    }
    const x = its() ?? [this.struck, ...this.passed].reduce<Wipe | undefined>((x, struck) => x ?? by(struck), undefined) ?? (texts && count(texts) ? this.unheard(c, texts) : undefined)
    const lost = x ? this.others(this.wipes.slice(0, this.wipes.indexOf(x))) : []
    if (x) {
      x.of = c
      c.wipe = x
      if (c.gone) c.gone.back = true
    }
    this.clearing = undefined
    this.passed = []
    lost.push(...this.others())
    this.tidy()
    return this.inNoPlace(lost)
  }
  /** It cleared some that this window never heard of: they were there before it, or in another conversation. */
  private unheard(c: Clear, texts: Texts): Wipe {
    const plain = (kind: Kind) => (text: string): Waiting => ({ kind, text, n: 0 })
    let x = this.wipes.find((x) => !x.of)
    if (!x && !c.before) {
      this.byTexts(texts)
      this.wiped(texts)
      return this.wipes.at(-1)!
    }
    if (!x) this.wipes.push((x = { was: EMPTY, got: [], unnamed: [], unsure: false }))
    const { was, got } = x
    const more = KINDS.flatMap((kind) => {
      const left = [...texts[kind]]
      for (const t of was[kind]) if (left.includes(t)) left.splice(left.indexOf(t), 1)
      return match((c.before ?? []).filter((w) => w.kind === kind), left, plain(kind))
    })
    x.got = inOrder([...more, ...got])
    return x
  }
  /** What `c` took out, and is to be sent again or given back. */
  left(c: Clear): Waiting[] {
    return (c.wipe?.got ?? []).filter((w) => !w.back)
  }
  /** `w` is dealt with. */
  dealt(c: Clear, w: Waiting): void {
    if (c.wipe) c.wipe.got = without(c.wipe.got, w)
  }
  done(c: Clear): void {
    c.done = true
    this.tidy() // but Pi may still show what it took out
  }

  /** Until nothing that `c` took out can still show, or `stop` says so: at once where that is known, else a moment. */
  async quiet(c: Clear, stop: () => boolean): Promise<void> {
    const end = Date.now() + LIMIT_MS
    while (c.wipe?.unsure && this.near !== undefined && !stop()) {
      const ms = Math.min(this.near + NEAR_MS, end) - Date.now()
      if (ms <= 0) return
      await new Promise<void>((r) => {
        this.wake = r
        setTimeout(r, ms)
      })
    }
  }
  /** Ends that wait. */
  hurry(): void {
    this.wake?.()
  }
}

/** Which messages `texts` names: those that are missing were first in the queue. */
function match(from: Waiting[], texts: string[], other: (text: string) => Waiting): Waiting[] {
  const left = [...from]
  const found = texts
    .toReversed()
    .map((text) => {
      const i = left.findLastIndex((w) => w.text === text)
      return i < 0 ? text : left.splice(i)[0]
    })
    .toReversed()
  return found.map((x) => (typeof x === 'string' ? other(x) : x))
}
