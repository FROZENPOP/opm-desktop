// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptySession, usePiStore, type SessionState } from '../../store'
import { Conversation } from '.'

const actions = {
  prompt: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  steer: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  followUp: vi.fn(async (..._a: unknown[]): Promise<boolean> => true)
}

function show(patch: Partial<SessionState> = {}): void {
  act(() => usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:\\work'), ...patch } }, activeKey: 'k', error: undefined }))
}
const box = (): HTMLTextAreaElement => screen.getByRole('textbox', { name: 'Message' })

let insert: (text: string) => void = () => {}
beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear())
  usePiStore.setState({ ...actions, sessions: {}, activeKey: undefined, error: undefined })
  render(
    <Conversation
      controls={<span>controls</span>}
      dialog={<section aria-label="Approval">card</section>}
      voice={(i) => {
        insert = i
        return (
          <button type="button" aria-label="Mic">
            mic
          </button>
        )
      }}
    />
  )
  show()
})
afterEach(cleanup)

describe('dialog slot', () => {
  it('renders the dialog directly above the composer box', () => {
    const card = screen.getByRole('region', { name: 'Approval' })
    expect(card.nextElementSibling).toContainElement(box())
  })
})

describe('voice slot', () => {
  it('7. renders in the tool row; insert puts text at the caret, spaced, and focuses the box', async () => {
    expect(screen.getByRole('button', { name: 'Mic' })).toBeInTheDocument()
    await userEvent.type(box(), 'fix thebug')
    box().setSelectionRange(7, 7)
    await userEvent.click(screen.getByRole('button', { name: 'Mic' }))
    expect(box()).not.toHaveFocus()
    act(() => insert('nasty'))
    expect(box()).toHaveValue('fix the nasty bug')
    expect(box()).toHaveFocus()
    expect(box().selectionStart).toBe('fix the nasty '.length)
    act(() => insert('old'))
    expect(box()).toHaveValue('fix the nasty old bug')
  })

  it('7. insert into an empty box adds no spaces; a selection is replaced', async () => {
    act(() => insert('hello'))
    expect(box()).toHaveValue('hello')
    box().setSelectionRange(0, 5)
    act(() => insert('bye'))
    expect(box()).toHaveValue('bye')
  })
})
