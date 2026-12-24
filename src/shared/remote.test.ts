import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RemoteMessage, RemoteRequests } from './remote'
import approval from '../../test/fake-remote/fixtures/snapshot-approval.json'
import live from '../../test/fake-remote/fixtures/snapshot-live.json'
import replies from '../../test/fake-remote/fixtures/replies.json'

/** JSON imports widen literals to string; this checks every field's name and shape all the same. */
type Loose<T> = T extends string ? string : T extends (infer U)[] ? Loose<U>[] : T extends object ? { [K in keyof T]: Loose<T[K]> } : T
type Replies = { [K in keyof typeof replies]: Loose<RemoteRequests[K]['out']> }

describe('the recorded messages both sides test against', () => {
  it('match the protocol types', () => {
    const typed: Replies = replies
    const snapshots: Loose<Extract<RemoteMessage, { t: 'snapshot' }>>[] = [live, approval]
    expect(Object.keys(typed)).toContain('hello')
    expect(snapshots.map((s) => s.seq)).toEqual([0, 0])
  })

  it('number the live updates one by one after the snapshot', () => {
    const lines = readFileSync(join(__dirname, '../../test/fake-remote/fixtures/live.jsonl'), 'utf8').trim().split('\n')
    const seqs = lines.map((l) => (JSON.parse(l) as { msg: { seq: number } }).msg.seq)
    expect(seqs).toEqual(seqs.map((_, i) => live.seq + i + 1))
  })
})
