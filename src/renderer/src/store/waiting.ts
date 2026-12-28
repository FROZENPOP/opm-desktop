// The window's own account of what waits in Pi's queue. Pi tells only the texts, and gives only those back; of the
// messages this window sent, the window still has the rest: what was typed, and the photos. Followed from Pi's events in
// their order (main follows the same line for the phones, and knows more of it: src/main/remote/pi-queue.ts).
//
// Pi 1.8.0 takes a message out of its queue some time before it shows it (message_start), and its list still names it
// until then. So a clear_queue in between hands a text back although the message still comes.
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
  /** Given back already. */
  back?: boolean
}

interface Shown {
  text: string
  images: string[]
}

/** One clear_queue. */
export interface Clear {
  /** What waited when it was sent, and what came until Pi answered. */
  seen: Waiting[]
  /** How many of those had come when the queue was last empty: any after that are not of this clear. */
  upTo?: number
  /** What it took out, as far as Pi listed it. */
  got?: Waiting[]
  /** What Pi took into the conversation since; `was`: what left the list with it, if that wasn't the clear itself. */
  shown: (Shown & { was?: Waiting })[]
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
const same = (w: Waiting, s: Shown): boolean => (w.images?.length ?? 0) === s.images.length && (w.images ?? []).every((x, i) => x.data === s.images[i])
/** Whether `w` can be what Pi shows. A photo too large for the model is made smaller or left out, with a line about it. */
const fits = (w: Waiting, s: Shown): boolean => {
  if (!w.draft) return s.text === w.text || s.text.startsWith(`${w.text}\n\n[Image`)
  return w.images?.length ? s.text === w.text || s.text.startsWith(`${w.text}\n\n[Image`) : s.text === w.text && !s.images.length
}
/** The one of `list` that Pi shows: the same photos say more than the order. */
const which = (list: Waiting[], s: Shown): Waiting | undefined => list.find((w) => fits(w, s) && same(w, s)) ?? list.find((w) => fits(w, s))
const without = (list: Waiting[], ...gone: (Waiting | undefined)[]): Waiting[] => list.filter((w) => !gone.includes(w))

export class WaitingLine {
  private list: Record<Kind, Waiting[]> = { steering: [], followUp: [] }
  /** Messages of this window that Pi's list hasn't named yet. */
  private sending: Waiting[] = []
  private clears = new Set<Clear>()
  /** Left Pi's list, each most likely because Pi shows it next. `sure`: it can't have been a clear. */
  private leaving: { w: Waiting; sure: boolean }[] = []
  /** Pi takes everything that waits at once, by its own setting. */
  private all: Record<Kind, boolean> = { steering: false, followUp: false }
  /** The last step between two answers, ms; undefined while Pi answers, and at rest. Not known yet counts as one. */
  private near: number | undefined = Date.now()
  /** Between turns: what Pi took out of its queue for the next one. While it compacts first, that is certain. */
  private next: Waiting[] = []
  private compacting = false
  /** Cleared, but Pi has them already: they still come, or are lost with the run. */
  private flying: Waiting[] = []
  private wake?: () => void

  /** What waits, steering first. */
  get waiting(): Waiting[] {
    return KINDS.flatMap((k) => this.list[k])
  }
  /** The same, and what Pi has taken out and not shown. */
  get held(): Waiting[] {
    return [...this.flying, ...this.waiting]
  }

  modes(steering: unknown, followUp: unknown): void {
    this.all = { steering: steering === 'all', followUp: followUp === 'all' }
  }

  /** This window is about to send `w`. */
  send(w: Waiting): void {
    this.sending.push(w)
  }
  /** Pi has answered that. */
  sent(w: Waiting, queued: boolean): void {
    if (!this.sending.includes(w)) return
    this.sending = without(this.sending, w)
    // In the queue with another text: an extension changed it.
    const other = queued ? this.list[w.kind].findLast((x) => !x.draft) : undefined
    if (other) Object.assign(other, { images: w.images, draft: w.draft })
  }

  /** The message the window shows at this place of its list. */
  at(kind: Kind, index: number, text: string): Waiting | undefined {
    const w = this.list[kind][index]
    return w?.text === text ? w : this.list[kind].find((x) => x.text === text)
  }

  /** Pi's list as it is now. */
  listed(texts: Texts): void {
    const before = this.waiting
    for (const k of KINDS) {
      const was = this.list[k]
      const old = Math.min(was.length, texts[k].length)
      const claim = (text: string): Waiting => this.claim(k, text)
      this.list[k] = [...match(was, texts[k].slice(0, old), claim), ...texts[k].slice(old).map(claim)]
    }
    const now = this.waiting
    const gone = without(before, ...now)
    // Pi takes them up one by one; more at once is a clear.
    if (gone.length === 1) this.leaving.push({ w: gone[0], sure: now.length > 0 })
    for (const c of this.clears) {
      c.seen.push(...without(now, ...before))
      if (!now.length) c.upTo = c.seen.length
    }
  }
  private claim(kind: Kind, text: string): Waiting {
    const its = this.sending.filter((w) => w.kind === kind)
    const w = its.find((x) => x.text === text) ?? its.find((x) => x.text.startsWith('/'))
    if (!w) return { kind, text }
    this.sending = without(this.sending, w)
    w.text = text
    return w
  }

  /** Resolves to messages that Pi had taken out of its queue and then lost: they are in no place any more. */
  event(e: PiEvent): Waiting[] {
    const now = Date.now()
    switch (e.type) {
      case 'queue_update':
        this.listed(e as unknown as Texts)
        return []
      case 'turn_end': {
        const { steering, followUp } = this.list
        const tools = 'toolResults' in e && Array.isArray(e.toolResults) && e.toolResults.length > 0
        const [kind, from]: [Kind, Waiting[]] = steering.length ? ['steering', steering] : ['followUp', tools ? [] : followUp]
        this.next = this.all[kind] ? [...from] : from.slice(0, 1)
        this.compacting = false
        this.near = now
        return []
      }
      case 'compaction_start':
        this.compacting = this.next.length > 0
        return []
      case 'agent_end':
      case 'turn_start':
        this.next = []
        this.compacting = false
        this.near = now
        return []
      case 'agent_start':
      case 'compaction_end':
        this.near = now
        return []
      case 'agent_settled':
        return this.rest()
      case 'message_start': {
        const message = (e as { message?: { role?: string; content?: unknown } }).message
        if (message?.role === 'assistant') return this.rest()
        if (message?.role === 'user') this.shown(contentOf(message.content))
      }
    }
    return []
  }

  /** Nothing that Pi took out before this can still show. */
  private rest(): Waiting[] {
    this.near = undefined
    this.leaving = []
    this.next = []
    this.compacting = false
    this.wake?.()
    return this.flying.splice(0)
  }

  private shown(s: Shown): void {
    if (this.near !== undefined) this.near = Date.now()
    const i = this.leaving.findIndex(({ w }) => fits(w, s))
    const left = i < 0 ? undefined : this.leaving.splice(i, 1)[0]
    if (left && !same(left.w, s)) {
      // Pi strikes the first text that is the same off its list. The photos say that it took another one.
      const other = this.waiting.find((w) => w.draft && fits(w, s) && same(w, s))
      if (other) {
        const { images, draft } = left.w
        Object.assign(left.w, { images: other.images, draft: other.draft })
        Object.assign(other, { images, draft })
      }
    }
    if (!left?.sure) for (const c of this.clears) c.shown.push({ ...s, was: left?.w })
    if (!left) this.flying = without(this.flying, which(this.flying, s))
  }

  // ---- The window's own clear_queue

  /** About to be sent. */
  clear(): Clear {
    const c: Clear = { seen: this.waiting, shown: [] }
    this.clears.add(c)
    return c
  }
  /** Pi's answer to it. */
  cleared(c: Clear, texts: Texts): void {
    const seen = c.seen.slice(0, c.upTo)
    const got = KINDS.flatMap((k) => match(seen.filter((w) => w.kind === k), texts[k], (text) => ({ kind: k, text })))
    c.got = got
    this.leaving = this.leaving.filter(({ w }) => !got.includes(w))
  }
  /** What it kept out of the conversation, as far as is known by now. */
  back(c: Clear): Waiting[] {
    let left = c.got ?? c.seen.slice(0, c.upTo ?? 0)
    for (const s of c.shown) left = without(left, s.was ?? which(left, s))
    return left
  }
  /** Those of `list` that Pi certainly has already: they are on their way into the conversation. */
  flies(list: Waiting[]): Waiting[] {
    const its = this.compacting ? list.filter((w) => this.next.includes(w)) : []
    this.flying.push(...without(its, ...this.flying))
    return its
  }
  done(c: Clear): void {
    this.clears.delete(c)
  }

  /** Until nothing that a clear took out can still show, or `stop` says so: at once while Pi answers, a moment between two answers. */
  async quiet(stop: () => boolean): Promise<void> {
    const end = Date.now() + LIMIT_MS
    while (this.near !== undefined && !stop()) {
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
  return texts
    .toReversed()
    .map((text) => {
      const i = left.findLastIndex((w) => w.text === text)
      return i < 0 ? other(text) : left.splice(i)[0]
    })
    .toReversed()
}
