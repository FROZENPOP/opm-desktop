// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { CodeBlock } from '../features/chat/code-block'
import { LiveReplyContext } from '../features/chat/live-reply'
import { highlightCode, highlightCodeNow, highlightFile } from './highlight'

// The real shared highlighter: nothing loads until code is first shown; once a language is loaded, highlighting is
// synchronous, so a code block that remounts in a reply never flashes back to plain text.
afterEach(cleanup)

it('loads lazily, then highlights a loaded language at once', async () => {
  expect(highlightCodeNow('const a = 1', 'ts')).toBeUndefined() // nothing loaded yet
  const first = await highlightCode('const a = 1', 'ts')
  expect(first).toContain('class="shiki')
  const now = highlightCodeNow('const a = 1', 'ts') // synchronous: a string, not a promise
  expect(typeof now).toBe('string')
  expect(now).toBe(first)
  expect(highlightCodeNow('print(1)', 'python')).toBeUndefined() // its grammar isn't loaded yet
  await highlightCode('print(1)', 'python')
  expect(highlightCodeNow('print(1)', 'python')).toContain('class="shiki')
  expect(highlightCodeNow('plain', 'no-such-lang')).toContain('plain') // unknown: shown as text, still at once
})

it('a code block in a live reply mounts highlighted once its language is loaded; elsewhere it highlights later', async () => {
  await highlightCode('x', 'ts')
  const live = render(
    <LiveReplyContext.Provider value>
      <CodeBlock code="const z = 1" lang="ts" />
    </LiveReplyContext.Provider>
  )
  expect(live.container.querySelector('pre.shiki')).toHaveTextContent('const z = 1') // in the first render
  live.unmount()
  const other = render(<CodeBlock code="const z = 1" lang="ts" />)
  expect(other.container.querySelector('pre.shiki')).toBeNull()
})

it('the File view tokens come from the same highlighter', async () => {
  const lines = await highlightFile('a.ts', 'const a = 1\nlet b = 2\n')
  expect(lines?.map((l) => l.map((t) => t.content).join(''))).toEqual(['const a = 1', 'let b = 2', ''])
  expect(await highlightFile('a.unknownext', 'x')).toBeUndefined()
})
