// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './markdown'
import { splitBlocks, type Blocks } from './stream-blocks'

const hl = vi.hoisted(() => ({
  code: vi.fn((_code: string, _lang: string): Promise<string> => new Promise(() => {})), // never resolves: blocks stay plain unless a test says
  now: vi.fn((_code: string, _lang: string): string | undefined => undefined)
}))
vi.mock('../../lib/highlight', () => ({ highlightCode: hl.code, highlightCodeNow: hl.now }))
afterEach(() => {
  cleanup()
  hl.code.mockReset().mockImplementation(() => new Promise(() => {}))
  hl.now.mockReset().mockReturnValue(undefined)
})

const SAMPLES: Record<string, string> = {
  'loose and nested lists': '- one\n\n- two\n  - nested a\n\n  - nested b\n\n    more of b\n\n1. first\n2. second\n\nAfter the list.\n',
  table: 'Intro\n\n| A | B |\n|---|:-:|\n| 1 | 2 |\n| 3 | 4 |\n\nAfter.\n',
  fences: 'Code:\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n~~~\ntilde\n~~~\n\n    indented\n\n    code\n\nEnd.\n',
  'unclosed fence': 'Start\n\n```py\nprint(1)\n\nprint(2)\n',
  'reference links': 'See [the docs][d] and [other].\n\nMore text.\n\n[d]: https://example.com/docs\n[other]: https://example.com/o\n',
  'HTML as text': 'A <b>bold</b> tag.\n\n<div>\n\nblock\n\n</div>\n\n<!-- a\n\ncomment -->\n\n<script>alert(1)</script>\n\nDone.\n',
  'fences in lists and inline triple backticks': '- ```js\n  a\n\n  b\n  ```\n\n```npm i```\n\n```\nx\n\ny\n```\n\nEnd.\n',
  'headings and quotes': '# Title\n\nPara one\nstill one.\n\n> quote\n\n> another\n\nSetext\n===\n\n---\n\nLast.\n'
}

/** Stream `text` into a Markdown in word-sized deltas, end the reply, and return its container. */
function stream(text: string): HTMLElement {
  const words = text.split(/(?<=[ \n])/)
  let shown = ''
  const { container, rerender } = render(<Markdown text={words[0]} streaming />)
  for (const w of words.slice(1)) {
    shown += w
    rerender(<Markdown text={words[0] + shown} streaming />)
  }
  rerender(<Markdown text={text} />)
  return container
}

describe('streaming markdown', () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    it(`after the reply ends the DOM equals one full parse: ${name}`, () => {
      const streamed = stream(text).innerHTML
      cleanup()
      const { container } = render(<Markdown text={text} />)
      expect(streamed).toBe(container.innerHTML)
    })
  }

  it('a highlighted code block stays highlighted when the reply ends', async () => {
    const html = (code: string): string => `<pre class="shiki"><code>${code}</code></pre>`
    hl.code.mockImplementation(async (code: string) => html(code))
    hl.now.mockImplementation((code: string) => html(code))
    const text = 'Here:\n\n```ts\nconst a = 1\n```\n'
    const { container, rerender } = render(<Markdown text={text} streaming />)
    await waitFor(() => expect(container.querySelector('pre.shiki')).not.toBeNull())
    rerender(<Markdown text={text} />)
    expect(container.querySelector('pre.shiki')).toHaveTextContent('const a = 1') // at once, never plain
  })

  it('when the reply ends, finished blocks keep their nodes, the selection in them and the focused Copy button', () => {
    const text = 'First paragraph to select.\n\n```ts\nconst a = 1\n```\n\nLast words'
    const { container, rerender } = render(<Markdown text={text} streaming />)
    const p = container.querySelector('p')!
    const copy = container.querySelector<HTMLButtonElement>('button[aria-label="Copy code"]')!
    copy.focus() // first: jsdom (unlike a browser) collapses the selection when a button takes focus
    const selection = window.getSelection()!
    selection.selectAllChildren(p)
    rerender(<Markdown text={text + '.'} />) // message_end
    expect(container.querySelector('p')).toBe(p)
    expect(selection.toString()).toBe('First paragraph to select.')
    expect(document.activeElement).toBe(copy)
    expect(container).toHaveTextContent('Last words.')
  })

  it('text a split could change (a link definition) ends as one full parse instead', () => {
    const text = 'See [docs].\n\nMore.\n\n[docs]: https://example.com/docs\n'
    const { container, rerender } = render(<Markdown text={text} streaming />)
    expect(container.querySelector('a')).toBeNull() // the definition comes later
    rerender(<Markdown text={text} />)
    expect(container.querySelector('a')).toHaveAttribute('href', 'https://example.com/docs')
  })
})

describe('splitBlocks', () => {
  const tail = (b: Blocks): string => b.text.slice(b.start)

  it('the growing block stays small however long the reply gets, and finished blocks never change', () => {
    let b: Blocks | undefined
    let text = ''
    let first: string | undefined
    for (let n = 0; n < 200; n++) {
      for (const w of `Paragraph ${n} with some words in it.\n\n`.split(/(?<= )/)) {
        text += w
        b = splitBlocks(text, b)
        expect(tail(b).length).toBeLessThan(100) // at most two paragraphs, at any length
      }
      first ??= b?.done[0]
    }
    expect(b?.done).toHaveLength(199)
    expect(b?.done[0]).toBe(first)
    expect(b?.done.join('') + tail(b!)).toBe(text)
  })

  it('does not split what a blank line does not end', () => {
    const one = (text: string): void => expect(splitBlocks(text).done, text).toEqual([])
    one('- a\n\n- b\n') // a loose list
    one('- a\n\n  more a\n') // list item content
    one('```\na\n\nb\n```\n') // a fence
    one('    a\n\n    b\n') // indented code
    one('<!-- a\n\nb -->\n') // an HTML comment
    one('<pre>\na\n\nb\n</pre>\n')
    expect(splitBlocks('para\n\nnext\n').done).toEqual(['para\n\n'])
    expect(splitBlocks('```\na\n```\n\nnext\n').done).toEqual(['```\na\n```\n\n'])
  })

  it('a fence opened on a list marker line, or a one-line ```code```, does not throw off later fences', () => {
    const later = '```\nx\n\ny\n```\n'
    expect(splitBlocks('- ```js\n  a\n  ```\n\nPara\n\n' + later).done).toEqual(['- ```js\n  a\n  ```\n\n', 'Para\n\n'])
    expect(splitBlocks('> ```\n> a\n> ```\n\nPara\n\n' + later).done).toEqual(['> ```\n> a\n> ```\n\n', 'Para\n\n'])
    expect(splitBlocks('```npm i```\n\nPara\n\n' + later).done).toEqual(['```npm i```\n\n', 'Para\n\n'])
  })

  it('starts over when the text is not an extension of the last one', () => {
    const a = splitBlocks('one\n\ntwo\n')
    const b = splitBlocks('other\n', a)
    expect(b.done).toEqual([])
    expect(a.done).toEqual(['one\n\n']) // the previous result is untouched
  })
})
