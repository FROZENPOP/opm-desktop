// One open session's numbered updates (ARCHITECTURE.md v13, Protocol: Watching). Text and tool-output appends are
// joined and sent at most every 50 ms; any other op goes at once, after what is queued, in the same update. The last
// 2,000 updates (and at most `maxBytes` of them) are kept, so a phone that reconnects gets exactly what it missed.
import { REMOTE_LIMITS, type RemoteOp, type RemotePush } from '../../shared/remote'

export const JOIN_MS = 50
const MAX_BYTES = 8 * 1024 * 1024

export interface FeedDeps {
  session: string
  epoch: string
  /** A new update, as the JSON text of its push. */
  emit(json: string, seq: number): void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  maxUpdates?: number
  maxBytes?: number
}

export class Feed {
  readonly epoch: string
  private seqNow = 0
  private log: { seq: number; json: string }[] = []
  private bytes = 0
  private pending: RemoteOp[] = []
  private timer: unknown
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (t: unknown) => void

  constructor(private deps: FeedDeps) {
    this.epoch = deps.epoch
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout))
  }

  get seq(): number {
    return this.seqNow
  }

  push(ops: RemoteOp[]): void {
    let now = false
    for (const op of ops) {
      if (op.op === 'append') {
        const last = this.pending.at(-1)
        if (last?.op === 'append' && last.id === op.id) this.pending[this.pending.length - 1] = { ...last, text: last.text + op.text }
        else this.pending.push(op)
      } else {
        this.pending.push(op)
        now = true
      }
    }
    if (now) this.flush()
    else if (this.pending.length && this.timer === undefined) this.timer = this.setTimer(() => this.flush(), JOIN_MS)
  }

  /** Sends what is queued as one update. Called before a snapshot, so the snapshot's seq covers it. */
  flush(): void {
    if (this.timer !== undefined) {
      this.clearTimer(this.timer)
      this.timer = undefined
    }
    if (!this.pending.length) return
    const ops = this.pending
    this.pending = []
    const seq = ++this.seqNow
    const push: RemotePush = { t: 'update', session: this.deps.session, epoch: this.epoch, seq, ops }
    const json = JSON.stringify(push)
    this.log.push({ seq, json })
    this.bytes += json.length
    const maxUpdates = this.deps.maxUpdates ?? REMOTE_LIMITS.replay
    const maxBytes = this.deps.maxBytes ?? MAX_BYTES
    while (this.log.length > maxUpdates || (this.bytes > maxBytes && this.log.length > 1)) this.bytes -= this.log.shift()!.json.length
    this.deps.emit(json, seq)
  }

  /** The updates after `after`, when this epoch still has all of them; undefined means a snapshot is needed. */
  since(epoch: string | undefined, after: number | undefined): string[] | undefined {
    if (epoch !== this.epoch || after === undefined || after > this.seqNow) return undefined
    if (after === this.seqNow) return []
    const first = this.log[0]?.seq
    if (first === undefined || first > after + 1) return undefined
    return this.log.filter((u) => u.seq > after).map((u) => u.json)
  }

  stop(): void {
    if (this.timer !== undefined) this.clearTimer(this.timer)
    this.timer = undefined
    this.pending = []
  }
}
