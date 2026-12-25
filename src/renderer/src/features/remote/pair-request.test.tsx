// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PiApi, RemotePairRequest } from '../../../../shared/ipc'
import { PairRequestHost } from '.'
import { ARM_MS, QUIET_MS } from './pair-request-dialog'

let request: (r: RemotePairRequest) => void
let ended: (id: string) => void
let answer: ReturnType<typeof vi.fn<NonNullable<PiApi['answerRemotePair']>>>
let user: UserEvent

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true }) // Testing Library waits on a timer of its own after each event
  user = userEvent.setup({ delay: null })
  answer = vi.fn(async (id) => ended(id))
  window.pi = {
    onRemotePairRequest: (cb: typeof request) => ((request = cb), () => {}),
    onRemotePairEnded: (cb: typeof ended) => ((ended = cb), () => {}),
    answerRemotePair: answer
  } as unknown as PiApi
  render(
    <>
      <textarea aria-label="Message" />
      <PairRequestHost />
    </>
  )
  screen.getByRole('textbox').focus()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const ask = (id: string, phone: string): void => act(() => request({ id, phone }))
const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms))
const button = (name: string): HTMLElement => screen.getByRole('button', { name })

it('names the phone, focuses Deny, and Enter denies', async () => {
  ask('1', "Sam's iPhone")
  expect(screen.getByRole('alertdialog', { name: "Allow Sam's iPhone to control OPM Desktop?" })).toBeInTheDocument()
  expect(button('Deny')).toHaveFocus()
  wait(ARM_MS)
  await user.keyboard('{Enter}')
  expect(answer.mock.calls).toEqual([['1', false]])
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByRole('textbox')).toHaveFocus()
})

it('Esc denies, and neither it nor any other key reaches the app', async () => {
  const onKey = vi.fn()
  window.addEventListener('keydown', onKey)
  ask('1', 'P')
  wait(ARM_MS)
  await user.keyboard('n')
  await user.keyboard('{Escape}')
  window.removeEventListener('keydown', onKey)
  expect(onKey).not.toHaveBeenCalled()
  expect(answer.mock.calls).toEqual([['1', false]])
})

it('a press or click already on its way when it appears answers nothing', async () => {
  ask('1', 'P')
  await user.keyboard('{Enter} {Escape}')
  expect(button('Allow')).toBeDisabled()
  await user.click(button('Allow'))
  expect(answer).not.toHaveBeenCalled()
})

it("typing that goes on can't choose Allow, not even with Tab and Enter; a deliberate Tab, then Enter, does", async () => {
  ask('1', 'P')
  wait(ARM_MS)
  await user.keyboard('/mo{Tab}{Enter}')
  expect(button('Allow')).toHaveFocus()
  await user.keyboard(' ')
  expect(answer).not.toHaveBeenCalled()
  fireEvent.keyDown(button('Allow'), { key: 'Enter', repeat: true })
  wait(QUIET_MS)
  await user.keyboard('{Enter}')
  expect(answer.mock.calls).toEqual([['1', true]])
})

it('a click beside the buttons keeps the focus in the dialog, so keys never reach the app behind', async () => {
  ask('1', 'P')
  for (const el of [button('Allow'), screen.getByRole('heading'), screen.getByRole('alertdialog').parentElement!]) {
    await user.click(el)
    expect(button('Deny')).toHaveFocus()
  }
  expect(answer).not.toHaveBeenCalled()
})

it('two requests queue, and a double click on the first answers only that one', async () => {
  ask('1', 'First')
  ask('2', 'Second')
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
  expect(screen.getByText('Another phone is waiting too.')).toBeInTheDocument()
  wait(ARM_MS)
  await user.click(button('Allow'))
  expect(screen.getByRole('alertdialog', { name: 'Allow Second to control OPM Desktop?' })).toBeInTheDocument()
  await user.click(button('Allow'))
  expect(answer.mock.calls).toEqual([['1', true]])
  expect(button('Deny')).toHaveFocus()
})

it('after two requests the focus is where it was before the first', async () => {
  ask('1', 'First')
  ask('2', 'Second')
  wait(ARM_MS)
  await user.keyboard('{Enter}')
  expect(button('Deny')).toHaveFocus()
  wait(ARM_MS)
  await user.keyboard('{Enter}')
  expect(answer.mock.calls).toEqual([['1', false], ['2', false]])
  expect(screen.getByRole('textbox')).toHaveFocus()
})

it('closes when main says the request is over, a waiting one included', () => {
  ask('1', 'First')
  ask('2', 'Second')
  act(() => ended('2'))
  expect(screen.queryByText(/waiting too/)).toBeNull()
  act(() => ended('1'))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(screen.getByRole('textbox')).toHaveFocus()
})

it('keeps the focus when something under it asks for it', () => {
  ask('1', 'P')
  act(() => screen.getByRole('textbox').focus())
  expect(button('Deny')).toHaveFocus()
})

it('an answer that fails shows why and can be given again', async () => {
  answer.mockRejectedValueOnce(new Error('no main'))
  ask('1', 'P')
  wait(ARM_MS)
  await user.click(button('Deny'))
  expect(screen.getByRole('alert')).toHaveTextContent("Couldn't send your answer: no main")
  await user.click(button('Deny'))
  expect(answer).toHaveBeenCalledTimes(2)
})
