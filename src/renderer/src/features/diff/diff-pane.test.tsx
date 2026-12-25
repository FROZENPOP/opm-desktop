// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createTwoFilesPatch } from 'diff'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore, type SessionState, type ToolRun } from '../../store'
import { DiffPane } from '.'
import { BOUND_NOTE, changeOf, collapse, findRun, linesFromPatch, toChange } from './diff-model'

const CWD = 'C:\\work\\proj'
const readFile = vi.fn<PiApi['readFile']>()

function setSession(tools: ToolRun[], diffTarget?: string): void {
  const s: SessionState = { ...emptySession('k1', CWD), tools: Object.fromEntries(tools.map((t) => [t.toolCallId, t])), diffTarget }
  usePiStore.setState({ sessions: { k1: s }, activeKey: 'k1' })
}
const setTarget = (id: string | undefined): void => {
  const s = usePiStore.getState().sessions.k1
  usePiStore.setState({ sessions: { k1: { ...s, diffTarget: id } } })
}
const target = (id: string | undefined): void => act(() => setTarget(id))

const OLD = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'].join('\n') + '\n'
const NEW = OLD.replace('b\n', 'B\n').replace('k\n', 'K\n')
// Pi's edit result: details.patch is a unified patch with 4 lines of context (the 8 lines between b and k stay in one hunk).
const editRun = (id: string, path = 'src/a.ts', patch = createTwoFilesPatch(path, path, OLD, NEW, undefined, undefined, { context: 4 })): ToolRun => ({
  toolCallId: id,
  toolName: 'edit',
  args: { path, edits: [{ oldText: 'b', newText: 'B' }] },
  result: { content: [{ type: 'text', text: `Successfully replaced 1 block(s) in ${path}.` }], details: { diff: '', patch } },
  isError: false,
  state: 'done'
})
const writeRun: ToolRun = {
  toolCallId: 'w1',
  toolName: 'write',
  args: { path: 'notes.md', content: 'one\ntwo\n' },
  result: { content: [{ type: 'text', text: 'ok' }] },
  state: 'done'
}
const failedRun: ToolRun = {
  toolCallId: 'x1',
  toolName: 'edit',
  args: { path: 'src/a.ts', edits: [{ oldText: 'zzz', newText: 'y' }] },
  result: { content: [{ type: 'text', text: 'Could not find the exact text in src/a.ts.' }] },
  isError: true,
  state: 'error'
}

const rowsOf = (kind: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(`tr[data-kind="${kind}"]`))
const cells = (tr: HTMLElement): string[] => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent ?? '')

beforeEach(() => {
  readFile.mockReset()
  ;(window as unknown as { pi: Partial<PiApi> }).pi = { readFile }
})
afterEach(cleanup)

it('hidden characters in a path are spelled out', () => {
  setSession([editRun('e1', `/w/bidi${String.fromCodePoint(0x202e)}gnp.txt`)], 'e1')
  render(<DiffPane />)
  expect(screen.getByTestId('diff-path')).toHaveTextContent('/w/bidi⟨U+202E⟩gnp.txt')
  expect(screen.getByTestId('diff-path')).toHaveAttribute('title', '/w/bidi⟨U+202E⟩gnp.txt')
})

it('the file is read again when Pi runs in another folder; a path is whole while the folder is not known', async () => {
  readFile.mockResolvedValue({ text: 'in the first' })
  setSession([editRun('e1', '/work/proj/a.txt')], 'e1')
  render(<DiffPane />)
  fireEvent.click(screen.getByRole('button', { name: 'File' }))
  expect(await screen.findByText('in the first')).toBeInTheDocument()
  readFile.mockResolvedValue({ text: 'in the second' })
  act(() => usePiStore.getState().setFolder('k1', '/work'))
  expect(screen.queryByText('in the first')).toBeNull()
  expect(await screen.findByText('in the second')).toBeInTheDocument()
  expect(screen.getByTestId('diff-path')).toHaveTextContent(/^proj\/a\.txt$/)
  readFile.mockResolvedValue({ error: 'Not known right now.' })
  act(() => usePiStore.getState().setFolder('k1', null))
  expect(await screen.findByRole('alert')).toHaveTextContent('Not known right now.')
  expect(screen.getByTestId('diff-path')).toHaveTextContent('/work/proj/a.txt')
})

describe('DiffPane', () => {
  it('renders nothing without a diffTarget', () => {
    setSession([editRun('e1')])
    const { container } = render(<DiffPane />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows an edit with added/removed lines and real line numbers', () => {
    setSession([editRun('e1')], 'e1')
    render(<DiffPane />)
    expect(screen.getByTestId('diff-path')).toHaveTextContent('src/a.ts')
    const [delB, delK] = rowsOf('del')
    const [addB, addK] = rowsOf('add')
    expect(cells(delB)).toEqual(['2', '', '-Removed: ', 'b'])
    expect(cells(addB)).toEqual(['', '2', '+Added: ', 'B'])
    expect(cells(delK)).toEqual(['11', '', '-Removed: ', 'k'])
    expect(cells(addK)).toEqual(['', '11', '+Added: ', 'K'])
    expect(delB.querySelector('[aria-hidden]')).toHaveTextContent('-')
    expect(addB.querySelector('[aria-hidden]')).toHaveTextContent('+')
  })

  it('shows a write as all added, and a failed call as its error', () => {
    setSession([writeRun, failedRun], 'w1')
    render(<DiffPane />)
    expect(rowsOf('add').map((r) => cells(r)[1] + cells(r)[3])).toEqual(['1one', '2two'])
    expect(rowsOf('del')).toHaveLength(0)
    target('x1')
    expect(screen.getByRole('alert')).toHaveTextContent('Could not find the exact text')
    expect(rowsOf('add')).toHaveLength(0)
  })

  it('collapses context to 3 lines around changes; an expander shows the rest', () => {
    setSession([editRun('e1')], 'e1')
    render(<DiffPane />)
    // a, then 8 unchanged lines c..j between the two changes, then l m n: c d e and h i j shown, f g folded
    expect(rowsOf('ctx').map((r) => cells(r)[3])).toEqual(['a', 'c', 'd', 'e', 'h', 'i', 'j', 'l', 'm', 'n'])
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more lines' }))
    expect(rowsOf('ctx').map((r) => cells(r)[3])).toEqual(['a', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'l', 'm', 'n'])
    expect(screen.queryByRole('button', { name: /more line/ })).toBeNull()
  })

  it('File view shows the file from readFile, or its error', async () => {
    readFile.mockResolvedValueOnce({ text: 'line one\nline two\n' })
    setSession([editRun('e1', 'notes.txt'), editRun('e2', 'gone.txt')], 'e1')
    render(<DiffPane />)
    fireEvent.click(screen.getByRole('button', { name: 'File' }))
    expect(await screen.findByText('line two')).toBeInTheDocument()
    expect(readFile).toHaveBeenCalledWith('k1', 'notes.txt')
    readFile.mockResolvedValueOnce({ error: 'gone.txt does not exist.' })
    target('e2')
    expect(await screen.findByRole('alert')).toHaveTextContent('gone.txt does not exist.')
  })

  it('finds the change in a resumed session from its messages', () => {
    const run = editRun('e9')
    const messages = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'e9', name: 'edit', arguments: run.args }] },
      { role: 'toolResult', toolCallId: 'e9', toolName: 'edit', ...(run.result as object), isError: false }
    ] as unknown as SessionState['messages']
    setSession([], 'e9')
    act(() => usePiStore.setState({ sessions: { k1: { ...usePiStore.getState().sessions.k1, messages } } }))
    render(<DiffPane />)
    expect(screen.getByRole('tab')).toHaveTextContent('a.ts')
    expect(cells(rowsOf('del')[0])).toEqual(['2', '', '-Removed: ', 'b'])
  })

  it('File view highlights known file types (shiki, no WebAssembly)', async () => {
    readFile.mockResolvedValueOnce({ text: 'const a = 1\n' })
    setSession([editRun('e1', 'src/a.ts')], 'e1')
    render(<DiffPane />)
    fireEvent.click(screen.getByRole('button', { name: 'File' }))
    await waitFor(() => expect(screen.getByText('const')).toHaveAttribute('style', expect.stringContaining('--shiki-dark')), { timeout: 5000 })
  })

  it('keeps a tab per opened change; tabs select, close, and Esc closes the pane', () => {
    setSession([editRun('e1'), editRun('e2'), editRun('e3', 'src/b.ts')], 'e1')
    const openDiff: MockInstance = vi.spyOn(usePiStore.getState(), 'openDiff')
    const closeDiff: MockInstance = vi.spyOn(usePiStore.getState(), 'closeDiff')
    render(<DiffPane />)
    target('e2')
    target('e3')
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['a.ts', 'a.ts (2)', 'b.ts'])
    expect(tabs[0]).toHaveAttribute('title', 'src/a.ts')
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(tabs[0])
    expect(openDiff).toHaveBeenCalledWith('e1')
    target('e3')

    fireEvent.click(screen.getByRole('button', { name: 'Close b.ts' })) // active tab: its neighbour opens
    expect(openDiff).toHaveBeenLastCalledWith('e2')
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts' }))
    expect(closeDiff).not.toHaveBeenCalled()
    // e2 is now the only change to a.ts, so it is labelled plain "a.ts"
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts' }))
    expect(closeDiff).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('tablist')).toBeNull()

    target('e1')
    // Esc closes the pane only: it is default-prevented so the composer's window Esc doesn't abort the run.
    let reachedWindow = false
    const onWindowKey = (e: KeyboardEvent): void => void (reachedWindow ||= !e.defaultPrevented)
    window.addEventListener('keydown', onWindowKey)
    const notCancelled = fireEvent.keyDown(screen.getByRole('tabpanel'), { key: 'Escape' })
    window.removeEventListener('keydown', onWindowKey)
    expect(notCancelled).toBe(false)
    expect(reachedWindow).toBe(false)
    expect(closeDiff).toHaveBeenCalledTimes(2)
    expect(usePiStore.getState().sessions.k1.diffTarget).toBeUndefined()
  })

  it('caps a 5,000-line diff at 2,000 rows with "Show all"', () => {
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')
    setSession([{ ...writeRun, args: { path: 'big.txt', content: big } }], 'w1')
    render(<DiffPane />)
    expect(rowsOf('add')).toHaveLength(2000)
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(rowsOf('add')).toHaveLength(5000)
  }, 20_000)

  it('mounts only the rows in view of a 5,000-line write, and follows the scroll', () => {
    // jsdom has no layout: rows are 20 px tall, the panel shows 400 px and the table starts at its top.
    const rect = (top: number, height: number): DOMRect => ({ top, height, bottom: top + height }) as DOMRect
    const panel = (): HTMLElement => screen.getByRole('tabpanel')
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'TR') return rect(0, 20)
      if (this.tagName === 'TABLE') return rect(-panel().scrollTop, 0)
      return rect(0, 400)
    })
    try {
      const big = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n')
      setSession([{ ...writeRun, args: { path: 'big.txt', content: big } }], 'w1')
      render(<DiffPane />)
      const shown = (): string[] => rowsOf('add').map((r) => cells(r)[1])
      expect(shown()).toHaveLength(20 + 40) // 20 in view, 40 overscan below
      expect(shown()[0]).toBe('1')
      const spacers = (): number[] =>
        Array.from(document.querySelectorAll<HTMLElement>('tr[aria-hidden="true"] td')).map((td) => parseFloat(td.style.height))
      expect(spacers()).toEqual([(2000 - 60) * 20]) // the 2,000-row cap keeps its full height
      expect(screen.getByRole('table', { name: 'Diff' })).toHaveAttribute('aria-rowcount', '2000')

      act(() => {
        panel().scrollTop = 1000 * 20
        fireEvent.scroll(panel())
      })
      expect(shown()[0]).toBe(String(1000 - 40 + 1))
      expect(shown().at(-1)).toBe(String(1020 + 40))
      expect(spacers()).toEqual([960 * 20, (2000 - 1060) * 20])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('a malformed patch never crashes: it falls back to the edit text, or shows an error', () => {
    const L = (...lines: string[]): string => lines.join(String.fromCharCode(10))
    const bad = [
      L('--- a', '+++ a', '@@ -1,5 +1,5 @@', ' x', '-b', '+B', ''), // counts larger than the hunk
      L('--- a', '+++ a', '@@ -1,-5 +1,-5 @@', '-b', '+B', ''), // negative counts
      L('--- a', '+++ a', '@@ -1,2 +1,2 @@', ' x', ''), // truncated hunk
      L('--- a', '+++ a', '@@ -3 +3 @@', '-b', '+B', '@@ -1,1 +1,1 @@', '-c', '+C', ''), // hunks out of order
      'not a patch at all @@ garbage'
    ]
    for (const patch of bad) {
      cleanup()
      setSession([editRun('e1', 'src/a.ts', patch)], 'e1')
      expect(() => render(<DiffPane />), patch).not.toThrow()
      // the edit's own oldText/newText: b -> B, without line numbers
      expect(rowsOf('del').map((r) => cells(r)[3]), patch).toEqual(['b'])
      expect(rowsOf('add').map((r) => cells(r)[3]), patch).toEqual(['B'])
    }
    cleanup()
    setSession([{ ...editRun('e1', 'src/a.ts', bad[0]), args: { path: 'src/a.ts' } }], 'e1')
    render(<DiffPane />)
    expect(screen.getByRole('alert')).toHaveTextContent('could not be read')
  })

  it('a target that is not an edit or write says so instead of waiting', () => {
    setSession([{ toolCallId: 'b1', toolName: 'bash', args: { command: 'ls' }, state: 'done' }], 'b1')
    render(<DiffPane />)
    expect(screen.getByRole('alert')).toHaveTextContent('does not change a file')
    expect(screen.queryByText(/Waiting/)).toBeNull()
  })

  it('takes focus when it opens and gives it back when it closes', () => {
    setSession([editRun('e1')])
    render(
      <>
        <button>edit row</button>
        <textarea aria-label="Message" />
        <DiffPane />
      </>
    )
    const row = screen.getByRole('button', { name: 'edit row' })
    row.focus()
    target('e1')
    expect(screen.getByRole('tabpanel')).toHaveFocus()
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(row).toHaveFocus()

    // the element it came from is gone: focus goes to the composer
    const gone = document.createElement('button')
    document.body.append(gone)
    gone.focus()
    target('e1')
    gone.remove()
    target(undefined)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  })

  it('says when the File view is shown without highlighting', async () => {
    readFile.mockResolvedValueOnce({ text: 'x'.repeat(70_000) })
    setSession([editRun('e1', 'big.ts')], 'e1')
    render(<DiffPane />)
    fireEvent.click(screen.getByRole('button', { name: 'File' }))
    expect(await screen.findByText(/Shown without highlighting/)).toBeInTheDocument()
  })
})

describe('diff model', () => {
  it('reads hunks and gaps from a patch', () => {
    const lines = linesFromPatch(createTwoFilesPatch('f', 'f', OLD, NEW, undefined, undefined, { context: 1 })) ?? []
    expect(lines.map((l) => l.kind)).toEqual(['ctx', 'del', 'add', 'ctx', 'gap', 'ctx', 'del', 'add', 'ctx'])
    expect(collapse(lines, new Set())).toHaveLength(lines.length) // nothing over 3 lines to fold
  })

  it('parses the ---/+++-only form Pi 1.8 emits and the full form with Index: lines alike', () => {
    const headersOnly = '--- README.md\n+++ README.md\n@@ -3,2 +3,2 @@\n # Title\n-Hello\n+Hello, world\n'
    const expected = [
      { kind: 'ctx', text: '# Title', old: 3, new: 3 },
      { kind: 'del', text: 'Hello', old: 4 },
      { kind: 'add', text: 'Hello, world', new: 4 }
    ]
    expect(linesFromPatch(headersOnly)).toEqual(expected)
    expect(linesFromPatch('Index: README.md\n' + '='.repeat(67) + '\n' + headersOnly)).toEqual(expected)
  })

  it('bounds the fallback diff: 8,000 unrelated lines per side render capped, quickly, with a note', () => {
    const side = (tag: string): string => Array.from({ length: 8000 }, (_, i) => `${tag} ${i} ${(i * 7919) % 8000}`).join(String.fromCharCode(10))
    const run: ToolRun = { toolCallId: 'h1', toolName: 'edit', args: { path: 'huge.ts', edits: [{ oldText: side('old'), newText: side('new') }] }, state: 'done' }
    setSession([run], 'h1')
    const t = performance.now()
    render(<DiffPane />)
    expect(performance.now() - t).toBeLessThan(4000) // unbounded, jsdiff took about 20 s here
    expect(screen.getByText(BOUND_NOTE)).toBeInTheDocument()
    expect(rowsOf('del')).toHaveLength(2000) // capped: the first 2,000 rows are the removed side
    expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument()
  }, 20_000)

  it('memoises the change per tool call, live or resumed', () => {
    const live = editRun('e1')
    expect(changeOf(live)).toBe(changeOf(live))
    const messages = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'e9', name: 'edit', arguments: live.args }] },
      { role: 'toolResult', toolCallId: 'e9', toolName: 'edit', ...(live.result as object), isError: false }
    ] as unknown as SessionState['messages']
    const s = { ...emptySession('k1', CWD), messages }
    const run = findRun(s, 'e9')
    expect(run).toBeDefined()
    expect(findRun({ ...s, messages: [...messages] }, 'e9')).toBe(run) // same call, new messages array: same run
  })

  it('falls back to the edit arguments while Pi has not returned a patch', () => {
    const change = toChange({ toolCallId: 'r', toolName: 'edit', args: { path: 'a', edits: [{ oldText: 'x\ny\n', newText: 'x\nz\n' }] }, state: 'running' })
    expect('lines' in change && change.lines.map((l) => `${l.kind}:${l.text}`)).toEqual(['ctx:x', 'del:y', 'add:z'])
  })
})
