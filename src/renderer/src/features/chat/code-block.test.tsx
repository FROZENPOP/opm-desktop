// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { CodeBlock } from './code-block'

const highlight = vi.hoisted(() => vi.fn(async (code: string) => `<pre class="shiki"><code>${code}</code></pre>`))
vi.mock('../../lib/highlight', () => ({ highlightCode: highlight, highlightCodeNow: () => undefined }))
afterEach(cleanup)

it('a highlighted block never drops back to plain text while it streams, and highlighting is throttled', async () => {
  const { container, rerender } = render(<CodeBlock code="a" lang="ts" />)
  await waitFor(() => expect(container.querySelector('pre.shiki')).toHaveTextContent('a'))
  highlight.mockClear()
  let code = 'a'
  for (let i = 0; i < 20; i++) {
    code += 'b'
    rerender(<CodeBlock code={code} lang="ts" />)
    expect(container.querySelector('pre.shiki')).not.toBeNull() // still the last highlight, never plain
  }
  await waitFor(() => expect(container.querySelector('pre.shiki')).toHaveTextContent(code))
  expect(highlight.mock.calls.length).toBeLessThanOrEqual(2) // 20 deltas within one throttle window
})

it('a failed highlight shows the current code as plain text, not the older highlight', async () => {
  const { container, rerender } = render(<CodeBlock code="old" lang="ts" />)
  await waitFor(() => expect(container.querySelector('pre.shiki')).toHaveTextContent('old'))
  highlight.mockRejectedValueOnce(new Error('no grammar'))
  rerender(<CodeBlock code="new" lang="ts" />)
  await waitFor(() => expect(container.querySelector('pre.shiki')).toBeNull())
  expect(container.querySelector('pre code')).toHaveTextContent('new')
})

it('shows a failed clipboard write', async () => {
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'))
  render(<CodeBlock code="x" lang="" />)
  await user.click(screen.getByRole('button', { name: 'Copy code' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Copy failed')
  expect(screen.getByRole('button', { name: 'Copy failed' })).toBeInTheDocument()
})
