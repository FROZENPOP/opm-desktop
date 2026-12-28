// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi, PiEvent, RpcCommandInput } from '../../../../shared/ipc'
import { connectPi, emptySession, usePiStore, type SessionState } from '../../store'
import { Conversation } from '.'
import { drafts } from './drafts'

const actions = {
  prompt: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  steer: vi.fn(async (..._a: unknown[]): Promise<boolean> => true),
  followUp: vi.fn(async (..._a: unknown[]): Promise<boolean> => true)
}

function show(patch: Partial<SessionState> = {}): void {
  act(() => usePiStore.setState({ sessions: { k: { ...emptySession('k', 'C:\\work'), ...patch } }, activeKey: 'k', error: undefined }))
}
const box = (): HTMLTextAreaElement => screen.getByRole('combobox', { name: 'Message' })
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const png = (name = 'shot.png'): File => new File([PNG], name, { type: 'image/png' })
const text = (name: string, body: BlobPart, type = 'text/plain'): File => new File([body], name, { type })
const picker = (): HTMLInputElement => screen.getByLabelText('Attach files')
const chips = (): HTMLElement => screen.getByRole('list', { name: 'Attachments' })
const chipNames = (): string[] => within(chips()).getAllByRole('listitem').map((li) => li.getAttribute('title') ?? '')
const IMAGE = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }

let insert: (text: string) => void = () => {}
// jsdom has no object URLs: hand out numbered ones and track which are live.
const live = new Set<string>()
let urls = 0
URL.createObjectURL = (blob: Blob): string => {
  const url = `blob:${blob.type}#${++urls}`
  live.add(url)
  return url
}
Element.prototype.scrollIntoView = () => {} // nor this
URL.revokeObjectURL = (url: string): void => void live.delete(url)

beforeEach(() => {
  Object.values(actions).forEach((f) => f.mockClear())
  drafts.clear()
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

describe('one composer per session', () => {
  it("draft, attachments and refusals stay with A; sending in B never carries A's image", async () => {
    act(() =>
      usePiStore.setState({
        sessions: { a: emptySession('a', 'C:\\a'), b: emptySession('b', 'C:\\b') },
        activeKey: 'a'
      })
    )
    await userEvent.type(box(), 'draft in A')
    await userEvent.upload(picker(), [png(), text('doc.pdf', '%PDF', 'application/pdf')])
    await screen.findByRole('img', { name: 'shot.png' })
    expect(screen.getByRole('alert')).toHaveTextContent('doc.pdf')

    act(() => usePiStore.setState({ activeKey: 'b' }))
    expect(box()).toHaveValue('')
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(box(), 'hi B{Enter}')
    expect(actions.prompt).toHaveBeenCalledWith('b', 'hi B', [])

    // Back in A, its unsent draft and attachment are still there (refusals are not kept).
    act(() => usePiStore.setState({ activeKey: 'a' }))
    expect(box()).toHaveValue('draft in A')
    expect(await screen.findByRole('img', { name: 'shot.png' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an exited session shows a failed action beside its exit reason', () => {
    show({ status: 'exited', error: 'Pi exited (code 3).', actionError: 'This session is not running' })
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Pi exited (code 3).',
      'This session is not running'
    ])
  })
})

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

describe('attachments', () => {
  it('1. an attached png reaches window.pi.send as images on prompt, steer and follow-up', async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: {} }))
    vi.stubGlobal('window', Object.assign(window, { pi: { send } as unknown as PiApi }))
    const { prompt, steer, followUp } = usePiStore.getInitialState()
    act(() => usePiStore.setState({ prompt, steer, followUp }))
    for (const [status, keys, type] of [
      ['idle', '{Enter}', 'prompt'],
      ['running', '{Enter}', 'steer'],
      ['running', '{Alt>}{Enter}{/Alt}', 'follow_up']
    ] as const) {
      act(() => usePiStore.setState((st) => ({ sessions: { k: { ...st.sessions.k, status } } })))
      await userEvent.upload(picker(), png())
      await screen.findByRole('img', { name: 'shot.png' })
      await userEvent.type(box(), `look${keys}`)
      expect(send).toHaveBeenLastCalledWith('k', { type, message: 'look', images: [IMAGE] })
    }
  })

  it('2. paste, drop and the file dialog each add attachments', async () => {
    await userEvent.upload(picker(), png('dialog.png'))
    fireEvent.paste(box(), { clipboardData: { files: [png('pasted.png')], types: ['Files'] } })
    fireEvent.dragOver(box(), { dataTransfer: { files: [], types: ['Files'] } })
    expect(screen.getByText('Drop files to attach')).toBeInTheDocument()
    fireEvent.drop(box(), { dataTransfer: { files: [text('dropped.txt', 'hi')], types: ['Files'] } })
    await screen.findByText('dropped.txt')
    await screen.findByRole('img', { name: 'pasted.png' })
    expect(screen.queryByText('Drop files to attach')).toBeNull()
    expect(chipNames().sort()).toEqual(['dialog.png, 8 B', 'dropped.txt, 2 B', 'pasted.png, 8 B'])
  })

  it('2. a paste with plain text pastes the text and attaches nothing', () => {
    const e = fireEvent.paste(box(), { clipboardData: { files: [png()], types: ['text/plain', 'Files'] } })
    expect(e).toBe(true) // not prevented
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
  })

  it('2. over-size, too many, PDF and binary files are refused with messages naming the file', async () => {
    await userEvent.upload(picker(), [
      ...['1', '2', '3', '4', '5', '6'].map((n) => png(`${n}.png`)),
      new File([PNG, new Uint8Array(10 * 1024 * 1024)], 'huge.png', { type: 'image/png' }),
      text('spec.pdf', '%PDF', 'application/pdf'),
      text('tool.exe', new Uint8Array([0x4d, 0x5a, 0, 1]), 'application/octet-stream')
    ])
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent("6.png wasn't added: at most 5 images per message.")
    expect(alert).toHaveTextContent('huge.png is 10.0 MB')
    expect(alert).toHaveTextContent('spec.pdf is a PDF')
    expect(alert).toHaveTextContent("tool.exe isn't a text file")
    expect(within(chips()).getAllByRole('listitem')).toHaveLength(5)
  })

  it('2. two overlapping adds of 3 images each keep 5 and refuse the sixth', async () => {
    const drop = (names: string[]): void =>
      void fireEvent.drop(box(), { dataTransfer: { files: names.map((n) => png(n)), types: ['Files'] } })
    drop(['a.png', 'b.png', 'c.png'])
    drop(['d.png', 'e.png', 'f.png'])
    expect(await screen.findByRole('alert')).toHaveTextContent("f.png wasn't added: at most 5 images per message.")
    expect(within(chips()).getAllByRole('listitem')).toHaveLength(5)
    await userEvent.type(box(), 'go{Enter}')
    expect(actions.prompt.mock.calls[0][2]).toHaveLength(5)
  })

  it('1. thumbnails use one object URL per image, kept across renders, revoked on remove, send and unmount', async () => {
    live.clear()
    await userEvent.upload(picker(), [png('a.png'), png('b.png'), png('c.png')])
    await screen.findByRole('img', { name: 'c.png' })
    const src = (n: string): string | null => screen.getByRole('img', { name: n }).getAttribute('src')
    const before = src('a.png')
    expect(live.size).toBe(3)
    await userEvent.type(box(), 'typing re-renders')
    expect(src('a.png')).toBe(before)
    expect(live.size).toBe(3)
    await userEvent.click(screen.getByRole('button', { name: 'Remove a.png' }))
    expect(live.has(before ?? '')).toBe(false)
    expect(live.size).toBe(2)
    await userEvent.type(box(), '{Enter}')
    expect(live.size).toBe(0)
    await userEvent.upload(picker(), png('d.png'))
    await screen.findByRole('img', { name: 'd.png' })
    expect(live.size).toBe(1)
    cleanup()
    expect(live.size).toBe(0)
  })

  it('3. a text file is inlined as a fenced block with its name; invalid UTF-8 is refused', async () => {
    await userEvent.upload(picker(), [text('a.ts', 'const a = 1\n'), text('bad.txt', new Uint8Array([0xff, 0xfe]))])
    expect(await screen.findByRole('alert')).toHaveTextContent("bad.txt isn't a text file (binary or not UTF-8)")
    await userEvent.type(box(), 'check{Enter}')
    expect(actions.prompt).toHaveBeenCalledWith('k', 'check\n\nFile: a.ts\n```\nconst a = 1\n```', [])
  })

  it('4. an image with a model that has no image input: warning shown, send blocked until removed', async () => {
    show({ model: { provider: 'p', id: 'text-only', input: ['text'] } })
    await userEvent.upload(picker(), png())
    expect(await screen.findByRole('img', { name: "This model can't read images" })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent("text-only can't read images. Remove them to send.")
    await userEvent.type(box(), 'look{Enter}')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(actions.prompt).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(actions.prompt).toHaveBeenCalledWith('k', 'look', [])
  })

  it('5. attachments clear after a successful send and stay after a failed one', async () => {
    await userEvent.upload(picker(), png())
    await screen.findByRole('img', { name: 'shot.png' })
    actions.prompt.mockResolvedValueOnce(false)
    await userEvent.type(box(), 'look{Enter}')
    expect(actions.prompt).toHaveBeenLastCalledWith('k', 'look', [IMAGE])
    expect(box()).toHaveValue('look')
    expect(screen.getByRole('img', { name: 'shot.png' })).toBeInTheDocument()
    await userEvent.type(box(), '{Enter}')
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
    expect(box()).toHaveValue('')
  })

  it('an image alone can be sent; each chip has a keyboard-reachable remove button', async () => {
    await userEvent.upload(picker(), [png(), text('n.md', '# n')])
    await screen.findByText('n.md')
    const remove = screen.getByRole('button', { name: 'Remove n.md' })
    remove.focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.queryByText('n.md')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(actions.prompt).toHaveBeenCalledWith('k', '', [IMAGE])
  })
})

describe('sent messages with attachments', () => {
  const sent = {
    role: 'user' as const,
    content: [
      { type: 'text' as const, text: 'check\n\nFile: a.ts\n```\nconst a = 1\n```' },
      { type: 'image' as const, data: 'iVBORw0KGgo=', mimeType: 'image/png' }
    ],
    timestamp: 1
  }

  it('6. the user bubble shows thumbnails; the overlay opens on click and closes with Esc without stopping a run', async () => {
    const abort = vi.fn(async () => [])
    act(() => usePiStore.setState({ abort }))
    show({ messages: [sent], status: 'running' })
    const bubble = screen.getByRole('log').querySelector('[data-label="You"]') as HTMLElement
    expect(bubble).toHaveTextContent('check')
    const thumb = within(bubble).getByRole('button', { name: 'View image 1 of 1' })
    expect(thumb.querySelector('img')?.getAttribute('src')).toMatch(/^blob:image\/png#/)
    await userEvent.click(thumb)
    const dialog = screen.getByRole('dialog', { name: 'Image 1 of 1' })
    expect(within(dialog).getByRole('img').getAttribute('src')).toMatch(/^blob:image\/png#/)
    expect(within(dialog).getByRole('button', { name: 'Close image' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(thumb).toHaveFocus()
    expect(abort).not.toHaveBeenCalled()
  })

  it('3. an inlined file shows as a chip with its text collapsed under it', async () => {
    show({ messages: [sent] })
    const chip = within(screen.getByRole('log')).getByRole('button', { name: /a\.ts/ })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('const a = 1')).toBeNull()
    expect(screen.getByRole('log')).not.toHaveTextContent('File: a.ts')
    await userEvent.click(chip)
    expect(screen.getByText('const a = 1')).toBeInTheDocument()
  })
})

describe('a send in flight keeps its session', () => {
  it('reports a draft until the send settles, though the box is already empty', async () => {
    const setDraft = vi.fn()
    let finish: (ok: boolean) => void = () => {}
    actions.prompt.mockImplementationOnce(() => new Promise<boolean>((r) => (finish = r)))
    act(() => usePiStore.setState({ setDraft }))
    await userEvent.type(box(), 'hello{Enter}')
    expect(box()).toHaveValue('')
    expect(setDraft).toHaveBeenLastCalledWith('k', true)
    await act(async () => finish(true))
    expect(setDraft).toHaveBeenLastCalledWith('k', false)
  })
})

describe('messages that wait, with photos', () => {
  type Sent = { type: string; message?: string; images?: { data: string }[] }
  /** Every message, as Pi got it. */
  let sent: Sent[]
  /** Answers the clone or fork that waits. */
  let answer: (data: object) => void
  /** A Pi that queues what comes while it runs, and answers a clone or fork only when told to. */
  const connect = (): void => {
    let list: string[] = []
    let emit: (e: object) => void = () => {}
    const update = (): void => emit({ type: 'queue_update', steering: [...list], followUp: [] })
    const pi = {
      send: async (_k: string, cmd: RpcCommandInput) => {
        await Promise.resolve()
        if (cmd.type === 'clone' || cmd.type === 'fork') return new Promise((r) => (answer = (data) => r({ ok: true, data })))
        if (cmd.type === 'get_fork_messages') return { ok: true, data: { messages: [{ entryId: 'e1', text: 'an old question' }] } }
        if (cmd.type === 'get_messages') return { ok: true, data: { messages: [] } }
        if (typeof cmd.message === 'string' && !cmd.message.startsWith('/opm-')) sent.push(cmd as Sent)
        if (cmd.type === 'steer') {
          list.push(String(cmd.message))
          update()
        }
        if (cmd.type === 'clear_queue') {
          const data = { steering: list, followUp: [] }
          list = []
          update()
          return { ok: true, data }
        }
        return { ok: true, data: {} }
      },
      onEvent: (cb: (k: string, e: PiEvent) => void) => ((emit = (e) => cb('k', e as PiEvent)), () => {}),
      onExit: () => () => {}
    }
    vi.stubGlobal('window', Object.assign(window, { pi: pi as unknown as PiApi }))
    connectPi(pi as unknown as PiApi)
    const { prompt, steer, followUp, abort, removeQueued } = usePiStore.getInitialState()
    act(() => usePiStore.setState({ prompt, steer, followUp, abort, removeQueued }))
  }
  const file = (n: number): File => new File([PNG, new Uint8Array([n])], `${n}.png`, { type: 'image/png' })
  const data = (n: number): string => btoa(String.fromCharCode(...PNG, n))
  const send = async (words: string, ...ns: number[]): Promise<void> => {
    await userEvent.upload(picker(), ns.map(file))
    for (const n of ns) await screen.findByRole('img', { name: `${n}.png` })
    await userEvent.type(box(), `${words}{Enter}`)
    await vi.waitFor(() => expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull())
  }
  const names = (...ns: number[]): string[] => ns.map((n) => `${n}.png, 9 B`)

  beforeEach(() => {
    usePiStore.getState().dropSession('k')
    sent = []
    connect()
    show({ status: 'running' })
  })

  it.each(['the button', 'Escape'])('Stop by %s: texts and photos are back in the box in order, and go out again as they were', async (how) => {
    await send('first', 1, 2)
    await send('second', 3)
    sent = []
    await (how === 'Escape' ? userEvent.keyboard('{Escape}') : userEvent.click(screen.getByRole('button', { name: 'Stop' })))
    await vi.waitFor(() => expect(box()).toHaveValue('first\nsecond'))
    expect(chipNames()).toEqual(names(1, 2, 3))
    expect(sent).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Remove 2.png' }))
    show({ ...usePiStore.getState().sessions.k, status: 'idle' })
    await userEvent.type(box(), '{Enter}')
    await vi.waitFor(() => expect(sent).toMatchObject([{ type: 'prompt', message: 'first\nsecond', images: [{ data: data(1) }, { data: data(3) }] }]))
  })

  it('more photos than one message may hold: all are shown, it says how many to remove, and only then can it be sent', async () => {
    await send('first', 1, 2, 3)
    await send('second', 4, 5, 6)
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('6 images are attached, and one message can have 5. Remove 1 to send.')
    expect(chipNames()).toEqual(names(1, 2, 3, 4, 5, 6))
    sent = []
    show({ ...usePiStore.getState().sessions.k, status: 'idle' })
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await userEvent.type(box(), '{Enter}')
    expect(sent).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Remove 4.png' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(box(), '{Enter}')
    await vi.waitFor(() => expect(sent.map((c) => c.images?.map((i) => i.data))).toEqual([[1, 2, 3, 5, 6].map(data)]))
  })

  it('of two with the same text, the X takes the one it is on: the other keeps its photo', async () => {
    await send('look', 1)
    await send('look', 2)
    sent = []
    await userEvent.click(screen.getAllByRole('button', { name: 'Remove queued message: look' })[0])
    await vi.waitFor(() => expect(sent).toMatchObject([{ type: 'steer', message: 'look', images: [{ data: data(2) }] }]))
    expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull()
  })

  it.each(['the button', 'Escape'])('a message held for a Clone that Pi never answers: Stop by %s gives it back, photo and all', async (how) => {
    show({ status: 'idle' })
    void usePiStore.getState().clone('k')
    await userEvent.upload(picker(), file(1))
    await screen.findByRole('img', { name: '1.png' })
    await userEvent.type(box(), 'hello{Enter}')
    expect(box()).toHaveValue('')
    await (how === 'Escape' ? userEvent.keyboard('{Escape}') : userEvent.click(screen.getByRole('button', { name: 'Stop' })))
    await vi.waitFor(() => expect(box()).toHaveValue('hello'))
    expect(chipNames()).toEqual(names(1))
    expect(sent).toEqual([])
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    usePiStore.getState().dropSession('k') // the clone's answer is never awaited again
  })
  it.each(['fork', 'clone'] as const)('Pi answers the %s only after Escape gave the message back: it stays in the box with its photo', async (what) => {
    show({ status: 'idle' })
    await userEvent.type(box(), `/${what}`)
    await userEvent.keyboard('{Escape}{Enter}')
    if (what === 'fork') await userEvent.click(await screen.findByRole('option', { name: /an old question/ }))
    await userEvent.upload(picker(), file(1))
    await screen.findByRole('img', { name: '1.png' })
    await userEvent.type(box(), 'hello{Enter}')
    expect(box()).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await vi.waitFor(() => expect(box()).toHaveValue('hello'))
    await act(async () => answer(what === 'fork' ? { text: 'an old question', cancelled: false } : { cancelled: false }))
    await vi.waitFor(() => expect(box()).toHaveValue(what === 'fork' ? 'hello\nan old question' : 'hello'))
    expect(chipNames()).toEqual(names(1))
    expect(sent).toEqual([])
    await userEvent.type(box(), '{Enter}')
    await vi.waitFor(() => expect(sent).toMatchObject([{ type: 'prompt', images: [{ data: data(1) }] }]))
  })
})
