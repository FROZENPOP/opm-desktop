// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PiApi } from '../../../../shared/ipc'
import { emptySession, usePiStore } from '../../store'
import { localImagePath } from './image-src'
import { Markdown } from './markdown'
import { toolImages } from './tool-info'
import { ToolRow } from './tool-row'

// jsdom has no object URLs.
let urls = 0
URL.createObjectURL = (blob: Blob): string => `blob:${blob.type}#${++urls}`
URL.revokeObjectURL = (): void => {}

const PNG = 'iVBORw0KGgo='
const img = (data = PNG, mimeType = 'image/png'): { type: 'image'; data: string; mimeType: string } => ({ type: 'image', data, mimeType })

const readImage = vi.fn<PiApi['readImage']>()
beforeEach(() => {
  readImage.mockReset()
  readImage.mockResolvedValue({ data: PNG, mimeType: 'image/png' })
  ;(window as unknown as { pi: Partial<PiApi> }).pi = { readImage }
})
afterEach(cleanup)

describe('toolImages', () => {
  it('returns png, jpeg, gif and webp blocks of a result or toolResult message', () => {
    const blocks = [img(), img(PNG, 'image/jpeg'), img(PNG, 'image/gif'), img(PNG, 'image/webp')]
    expect(toolImages({ content: [{ type: 'text', text: 'Read image' }, ...blocks] })).toEqual(blocks)
    expect(toolImages({ role: 'toolResult', toolCallId: 'a', content: [img()], isError: false })).toEqual([img()])
  })

  it('leaves out other types, malformed blocks and non-results', () => {
    expect(
      toolImages({
        content: [
          img(PNG, 'image/svg+xml'),
          img(PNG, 'image/bmp'),
          img('not base64!'),
          img('abc'),
          { type: 'image', data: 42, mimeType: 'image/png' },
          { type: 'image', mimeType: 'image/png' },
          null
        ]
      })
    ).toEqual([])
    expect(toolImages('text')).toEqual([])
    expect(toolImages(undefined)).toEqual([])
    expect(toolImages({ content: 'x' })).toEqual([])
  })
})

describe('ToolRow thumbnails', () => {
  const row = (output: unknown): void =>
    void render(<ToolRow id="t1" name="read" args={{ path: 'chart.png' }} output={output} state="done" />)

  it('shows thumbnails without expanding; a click opens the overlay and Esc closes it', async () => {
    row({ content: [{ type: 'text', text: 'Read image file' }, img(), img()] })
    expect(screen.getByRole('button', { name: /read/ })).toHaveAttribute('aria-expanded', 'false')
    const thumb = screen.getByRole('button', { name: 'View image 2 of 2' })
    expect(thumb.querySelector('img')?.getAttribute('src')).toMatch(/^blob:image\/png#/)
    await userEvent.click(thumb)
    const dialog = screen.getByRole('dialog', { name: 'Image 2 of 2' })
    expect(within(dialog).getByRole('img').getAttribute('src')).toMatch(/^blob:image\/png#/)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(thumb).toHaveFocus()
  })

  it('shows at most 5 and counts the rest', () => {
    row({ content: Array.from({ length: 8 }, () => img()) })
    expect(screen.getAllByRole('button', { name: /^View image/ })).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'View image 5 of 5' })).toBeInTheDocument()
    expect(screen.getByText('3 more images')).toBeInTheDocument()
  })

  it('shows nothing for an svg or malformed block', () => {
    row({ content: [img(PNG, 'image/svg+xml'), img('@@@@')] })
    expect(screen.queryByRole('button', { name: /View image/ })).toBeNull()
    expect(screen.queryByText(/more image/)).toBeNull()
  })
})

describe('localImagePath', () => {
  it('keeps relative, drive and file: paths and decodes percent-encoding', () => {
    expect(localImagePath('chart.png')).toBe('chart.png')
    expect(localImagePath('out/my%20chart.png')).toBe('out/my chart.png')
    expect(localImagePath('C:%5Cwork%5Cchart.png')).toBe('C:\\work\\chart.png')
    expect(localImagePath('C:/work/chart.png')).toBe('C:/work/chart.png')
    expect(localImagePath('file:///C:/work/my%20chart.png')).toBe('file:///C:/work/my%20chart.png')
    expect(localImagePath('%5C%5Chost%5Cshare%5Cx.png')).toBe('\\\\host\\share\\x.png') // main refuses it
  })

  it('drops web, data and other schemes, and //host', () => {
    for (const src of ['https://x.test/a.png', 'http://x.test/a.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)', '//host/a.png', '', undefined]) {
      expect(localImagePath(src), String(src)).toBeUndefined()
    }
  })
})

describe('Markdown images', () => {
  const md = (text: string, streaming = false): ReturnType<typeof render> =>
    render(<Markdown text={text} sessionKey="k" streaming={streaming} />)

  it('reads a local image once the reply has finished, and opens it in the overlay', async () => {
    const { rerender } = md('See ![chart](chart.png)', true)
    expect(screen.getByText('chart')).toBeInTheDocument()
    expect(readImage).not.toHaveBeenCalled()
    rerender(<Markdown text="See ![chart](chart.png)" sessionKey="k" streaming={false} />)
    const button = await screen.findByRole('button', { name: 'View image chart' })
    expect(readImage).toHaveBeenCalledWith('k', 'chart.png')
    expect(within(button).getByRole('img', { name: 'chart' }).getAttribute('src')).toMatch(/^blob:image\/png#/)
    await userEvent.click(button)
    expect(screen.getByRole('dialog', { name: 'chart' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('passes drive paths and file: URLs through as written', async () => {
    md('![a](C:\\work\\a.png) ![b](file:///C:/work/b%20c.png)')
    await screen.findAllByRole('button', { name: /View image/ })
    expect(readImage.mock.calls).toEqual([
      ['k', 'C:\\work\\a.png'],
      ['k', 'file:///C:/work/b%20c.png']
    ])
  })

  it('reads it again when Pi runs in another folder, and not while that is not known', async () => {
    usePiStore.setState({ sessions: { k: emptySession('k', undefined) } })
    md('![chart](chart.png)')
    await act(async () => {})
    expect(readImage).not.toHaveBeenCalled()
    act(() => usePiStore.getState().setFolder('k', 'C:\\a'))
    await screen.findByRole('button', { name: 'View image chart' })
    act(() => usePiStore.getState().setFolder('k', 'C:\\b'))
    expect(readImage).toHaveBeenCalledTimes(2)
    usePiStore.setState({ sessions: {} })
  })

  it('reads each image once per mount, not on every render', async () => {
    const { rerender } = md('![chart](chart.png)')
    await screen.findByRole('button', { name: 'View image chart' })
    for (let i = 0; i < 3; i++) rerender(<Markdown text={'![chart](chart.png)' + ' '.repeat(i)} sessionKey="k" streaming={false} />)
    expect(readImage).toHaveBeenCalledTimes(1)
  })

  it('shows the alt text (or file name) with the reason when the read fails', async () => {
    readImage.mockResolvedValue({ error: 'That path is outside the session folder.' })
    md('![](../outside.png) ![secret](C:\\other\\x.png)')
    await waitFor(() => expect(screen.getByText('outside.png')).toHaveAttribute('title', 'That path is outside the session folder.'))
    expect(screen.getByText('secret')).toHaveAttribute('title', 'That path is outside the session folder.')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('makes no request for web, data or other srcs; links keep their behaviour', async () => {
    md('![web](https://x.test/a.png) ![inline](data:image/png;base64,AAAA) ![](//host/b.png) [docs](https://example.com) [file](file:///C:/x)')
    expect(screen.getByText('web')).toBeInTheDocument()
    expect(screen.getByText('inline')).toBeInTheDocument()
    expect(screen.getByText('b.png')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com')
    expect(screen.queryByRole('link', { name: 'file' })).toBeNull()
    await act(async () => {})
    expect(readImage).not.toHaveBeenCalled()
  })

  it('never renders raw HTML images', () => {
    md('<img src="chart.png">')
    expect(document.querySelector('img')).toBeNull()
    expect(readImage).not.toHaveBeenCalled()
  })
})
