// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LIVE_SHARE, Markdown } from './markdown'

// The block a reply is still writing is parsed again no sooner than LIVE_SHARE × its last parse time after that
// parse started, so a long block's share of the renderer stays bounded; the latest text always shows within that
// time, and at once when the reply ends. A cheap block parses on every update.

const clock = vi.hoisted(() => ({ now: 0, cost: 10, parses: [] as string[] }))
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => {
    clock.parses.push(children)
    clock.now += clock.cost // the parse takes `cost` ms
    return <p>{children}</p>
  },
  defaultUrlTransform: (url: string) => url
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now)
  clock.now = 0
  clock.cost = 10
  clock.parses = []
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Let `ms` pass on both the parse clock and the timers. */
const wait = (ms: number): void =>
  act(() => {
    clock.now += ms
    vi.advanceTimersByTime(ms)
  })

it('a costly growing block is parsed at most every LIVE_SHARE × its cost, and the latest text shows by then', () => {
  expect(LIVE_SHARE).toBe(4)
  const { container, rerender } = render(<Markdown text="one" streaming />)
  expect(clock.parses).toEqual(['one']) // parsed from 0 to 10 ms: the next parse may start at 40 ms
  wait(5)
  rerender(<Markdown text="one two" streaming />)
  wait(20)
  rerender(<Markdown text="one two three" streaming />)
  expect(clock.parses).toEqual(['one'])
  expect(container).toHaveTextContent('one')
  wait(5) // 40 ms: the timer shows the latest text
  expect(clock.parses).toEqual(['one', 'one two three'])
  expect(container).toHaveTextContent('one two three')
})

it('the latest text shows at once when the reply ends', () => {
  const { container, rerender } = render(<Markdown text="one" streaming />)
  wait(1)
  rerender(<Markdown text="one two" streaming />)
  expect(container).not.toHaveTextContent('one two')
  rerender(<Markdown text="one two." />)
  expect(container).toHaveTextContent('one two.')
  wait(100)
  expect(clock.parses).toEqual(['one', 'one two.']) // no late parse after the end
})

it('a cheap block parses on every update', () => {
  clock.cost = 0.2
  const { container, rerender } = render(<Markdown text="a" streaming />)
  for (const t of ['a b', 'a b c', 'a b c d']) {
    wait(1) // updates come at least this far apart (the store batches every 33 ms)
    rerender(<Markdown text={t} streaming />)
    expect(container).toHaveTextContent(t)
  }
  expect(clock.parses).toHaveLength(4)
})

it('finished blocks are never parsed again while the reply grows', () => {
  clock.cost = 0.2
  const { rerender } = render(<Markdown text={'First.\n\nSecond'} streaming />)
  wait(1)
  rerender(<Markdown text={'First.\n\nSecond.\n\nThird'} streaming />)
  wait(1)
  rerender(<Markdown text={'First.\n\nSecond.\n\nThird and more'} streaming />)
  wait(1)
  rerender(<Markdown text={'First.\n\nSecond.\n\nThird and more.\n\nFourth'} streaming />)
  // Each finished block is parsed once as its finished text, never again as the reply grows.
  expect(clock.parses.filter((t) => t === 'First.\n\n')).toHaveLength(1)
  expect(clock.parses.filter((t) => t === 'Second.\n\n')).toHaveLength(1)
})
