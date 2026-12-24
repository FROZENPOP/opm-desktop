// The feed: appends joined into one update per 50 ms in order, exact replay after a reconnect, a snapshot when the
// epoch or seq can't be served, and a log that never grows past its limits.
import { describe, expect, it } from 'vitest'
import type { RemoteOp, RemotePush } from '../../shared/remote'
import { Feed, JOIN_MS } from './feed'

type Update = Extract<RemotePush, { t: 'update' }>
interface Harness {
  f: Feed
  sent: { seq: number; push: Update }[]
  timers: { fn: () => void; ms: number }[]
  tick(): void
}

function feed(opts: { maxUpdates?: number; maxBytes?: number } = {}): Harness {
  const sent: Harness['sent'] = []
  const timers: Harness['timers'] = []
  const f = new Feed({
    session: 's-1',
    epoch: 'e-1',
    emit: (json, seq) => sent.push({ seq, push: JSON.parse(json) as Update }),
    setTimer: (fn, ms) => {
      const t = { fn, ms }
      timers.push(t)
      return t
    },
    clearTimer: (t) => timers.splice(timers.indexOf(t as (typeof timers)[number]), 1),
    ...opts
  })
  const tick = (): void => timers.splice(0).forEach((t) => t.fn())
  return { f, sent, timers, tick }
}

const app = (id: string, text: string): RemoteOp => ({ op: 'append', id, text })
const state = (n: number): RemoteOp => ({ op: 'state', state: { title: `t${n}`, folder: 'f', status: 'running', queue: { steering: [], followUp: [] } } })

describe('Feed', () => {
  it('joins a burst of appends into one update per 50 ms, in order', () => {
    const { f, sent, timers, tick } = feed()
    for (let i = 0; i < 100; i++) f.push([app('i-1', `${i} `)])
    f.push([app('i-2', 'a')])
    f.push([app('i-1', 'b')])
    expect(sent).toHaveLength(0)
    expect(timers).toHaveLength(1)
    expect(timers[0].ms).toBe(JOIN_MS)
    tick()
    expect(sent).toHaveLength(1)
    expect(sent[0].push.ops).toEqual([app('i-1', Array.from({ length: 100 }, (_, i) => `${i} `).join('')), app('i-2', 'a'), app('i-1', 'b')])
    expect(sent[0].push).toMatchObject({ t: 'update', session: 's-1', epoch: 'e-1', seq: 1 })
  })

  it('sends any other op at once, after the appends queued before it, in the same update', () => {
    const { f, sent, timers } = feed()
    f.push([app('i-1', 'x')])
    f.push([app('i-1', 'y'), state(1), app('i-1', 'z')])
    expect(sent.map((s) => s.push.ops)).toEqual([[app('i-1', 'xy'), state(1), app('i-1', 'z')]])
    expect(timers).toHaveLength(0)
  })

  it('numbers updates one by one and replays exactly what was missed', () => {
    const { f, sent } = feed()
    for (let i = 1; i <= 10; i++) f.push([state(i)])
    expect(sent.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(f.since('e-1', 7)!.map((j) => (JSON.parse(j) as { seq: number }).seq)).toEqual([8, 9, 10])
    expect(f.since('e-1', 10)).toEqual([])
    expect(f.since('e-1', 0)).toHaveLength(10)
  })

  it('needs a snapshot when the epoch is another, the seq is ahead, or the missed updates are gone', () => {
    const { f } = feed({ maxUpdates: 5 })
    for (let i = 1; i <= 10; i++) f.push([state(i)])
    expect(f.since('e-0', 9)).toBeUndefined()
    expect(f.since(undefined, 9)).toBeUndefined()
    expect(f.since('e-1', undefined)).toBeUndefined()
    expect(f.since('e-1', 11)).toBeUndefined()
    expect(f.since('e-1', 4)).toBeUndefined()
    expect(f.since('e-1', 5)).toHaveLength(5)
  })

  it('keeps at most 2,000 updates and at most its byte limit, however long it runs', () => {
    const { f } = feed()
    for (let i = 1; i <= 2500; i++) f.push([state(i)])
    expect(f.since('e-1', 499)).toBeUndefined()
    expect(f.since('e-1', 500)).toHaveLength(2000)

    const small = feed({ maxBytes: 10_000 })
    for (let i = 0; i < 100; i++) small.f.push([{ op: 'put', item: { id: `i-${i}`, kind: 'text', markdown: 'x'.repeat(1000) } }])
    const kept = small.f.since('e-1', 99 - 8)
    expect(kept === undefined || kept.join('').length <= 10_000).toBe(true)
    expect(small.f.since('e-1', 50)).toBeUndefined()
    // One update bigger than the limit is still kept, so the newest is always replayable.
    small.f.push([{ op: 'put', item: { id: 'big', kind: 'text', markdown: 'x'.repeat(20_000) } }])
    expect(small.f.since('e-1', 100)).toHaveLength(1)
  })

  it('flushes what is queued before a snapshot, and stop drops it', () => {
    const { f, sent, timers } = feed()
    f.push([app('i-1', 'a')])
    f.flush()
    expect(sent).toHaveLength(1)
    expect(timers).toHaveLength(0)
    f.push([app('i-1', 'b')])
    f.stop()
    expect(timers).toHaveLength(0)
    f.flush()
    expect(sent).toHaveLength(1)
  })
})
