// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeatureBoundary } from './feature-boundary'

let broken = true
let renders = 0
function Flaky(): React.JSX.Element {
  renders++
  if (broken) throw new Error('bad patch')
  return (
    <p>
      diff ok <button type="button">diff action</button>
    </p>
  )
}

afterEach(cleanup)

describe('FeatureBoundary', () => {
  it('contains a render error to its section and remounts it on Try again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // React reports the caught error
    broken = true
    render(
      <>
        <FeatureBoundary name="Conversation">
          <p>conversation</p>
        </FeatureBoundary>
        <FeatureBoundary name="Diff pane">
          <Flaky />
        </FeatureBoundary>
      </>
    )
    expect(screen.getByText('conversation')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Diff pane failed to render.')
    expect(screen.getByRole('alert').textContent).toContain('bad patch')

    broken = false
    const before = renders
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    expect(renders).toBeGreaterThan(before)
    expect(screen.getByText(/diff ok/)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('conversation')).toBeTruthy()
    vi.restoreAllMocks()
  })

  it('keeps focus on Try again while the error persists, and moves it into the section when it recovers', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    broken = true
    render(
      <FeatureBoundary name="Diff pane">
        <Flaky />
      </FeatureBoundary>
    )
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' }))

    broken = false
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'diff action' }))
    vi.restoreAllMocks()
  })

  it('resets when resetKey changes', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    broken = true
    const { rerender } = render(
      <FeatureBoundary name="Conversation" resetKey="a">
        <Flaky />
      </FeatureBoundary>
    )
    expect(screen.getByRole('alert')).toBeTruthy()
    broken = false
    rerender(
      <FeatureBoundary name="Conversation" resetKey="b">
        <Flaky />
      </FeatureBoundary>
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(/diff ok/)).toBeTruthy()
    vi.restoreAllMocks()
  })
})
