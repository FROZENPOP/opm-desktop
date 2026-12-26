// The keys phones give their messages (ARCHITECTURE.md v15): each is sent once, and its phone, and no other, is told
// what became of it. In memory only: after a restart every key is unknown, and session ids are new too.
import type { RemoteFate } from '../../shared/remote'
import { RemoteError } from './server'
import type { LastWord } from './pi-queue'

/** Messages with a last word that are kept for each phone, the newest. One without is always kept. */
export const KEYS_KEPT = 1000

export interface Sent {
  readonly phone: string
  readonly key: string
  readonly session: string
  fate: RemoteFate
  /** The first request's answer, for every later one with this key. */
  answer: Promise<object>
  /** That answer was good. Until then the message may yet turn out refused, and its phone isn't told anything. */
  accepted: boolean
  /** Copies that have no last word yet: the window sends a message again when it takes another out of Pi's queue. */
  copies: number
  /** One copy went where nobody can tell. */
  unsure: boolean
}

/** A stop of a phone that is under way. */
interface Stop {
  running: number
  kept: Set<Sent>
}

export class MessageKeys {
  private phones = new Map<string, Map<string, Sent>>()
  private stops = new Map<string, Stop>()

  /** `tell`: the last word on a message, for its phone. */
  constructor(private tell: (phone: string, key: string, fate: RemoteFate) => void) {}

  /** Runs `act` for the first request with this key; every other gets the same answer, once there is one. */
  once(phone: string, key: string, session: string, act: (sent: Sent) => Promise<object>): Promise<object> {
    let mine = this.phones.get(phone)
    if (!mine) this.phones.set(phone, (mine = new Map()))
    const before = mine.get(key)
    if (before) {
      if (before.session !== session) throw new RemoteError('invalid', 'That key was used for a message to another session.')
      return before.answer
    }
    const sent: Sent = { phone, key, session, fate: 'waiting', answer: Promise.resolve({}), accepted: false, copies: 1, unsure: false }
    mine.set(key, sent)
    sent.answer = act(sent).then(
      (r) => {
        sent.accepted = true
        if (sent.fate !== 'waiting') this.known(sent)
        return r
      },
      (e: unknown) => {
        if (mine.get(key) === sent) mine.delete(key) // it may be sent again
        throw e
      }
    )
    return sent.answer
  }

  again(sent: Sent): void {
    sent.copies++
  }

  /** The last word on one copy. In the conversation once is in the conversation. */
  ended(sent: Sent, word: LastWord): void {
    if (sent.fate !== 'waiting') return
    sent.copies--
    if (word === 'unknown') sent.unsure = true
    if (word !== 'taken' && sent.copies > 0) return
    sent.fate = word === 'taken' ? 'taken' : sent.unsure ? 'unknown' : 'returned'
    if (sent.accepted) this.known(sent)
  }

  fates(phone: string, keys: string[]): Record<string, RemoteFate> {
    const mine = this.phones.get(phone)
    return Object.fromEntries(keys.map((k) => [k, mine?.get(k)?.fate ?? 'unknown']))
  }

  /** The phone was removed. */
  forget(phone: string): void {
    this.phones.delete(phone)
  }

  /** While a phone's stop runs, what becomes of its messages in that session waits, so that its answer says it first.
   * They are told all the same: the answer may not arrive. */
  stopping(phone: string, session: string): () => void {
    const id = `${phone} ${session}`
    let stop = this.stops.get(id)
    if (!stop) this.stops.set(id, (stop = { running: 0, kept: new Set() }))
    const s = stop
    s.running++
    return () => {
      if (--s.running) return
      this.stops.delete(id)
      for (const sent of s.kept) this.known(sent)
    }
  }

  private known(sent: Sent): void {
    const mine = this.phones.get(sent.phone)
    if (mine?.get(sent.key) !== sent) return
    const stop = this.stops.get(`${sent.phone} ${sent.session}`)
    if (stop) return void stop.kept.add(sent)
    this.tell(sent.phone, sent.key, sent.fate)
    let over = -KEYS_KEPT
    for (const s of mine.values()) if (s.fate !== 'waiting') over++
    for (const s of mine.values()) {
      if (over <= 0) return
      if (s.fate === 'waiting' || !s.accepted) continue
      mine.delete(s.key)
      over--
    }
  }
}
