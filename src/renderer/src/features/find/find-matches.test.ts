// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { findRanges, matchPositions, nearest } from './find-matches'

const dom = (html: string): HTMLElement => {
  const el = document.createElement('div')
  el.innerHTML = html
  document.body.replaceChildren(el)
  return el
}

it('ignores case and finds every match without overlap', () => {
  const el = dom('<p>Foo foo FOO fofoo</p>')
  expect(findRanges(el, 'foo').map(String)).toEqual(['Foo', 'foo', 'FOO', 'foo'])
  expect(findRanges(el, 'aa')).toHaveLength(0)
  expect(findRanges(dom('<p>aaaa</p>'), 'aa')).toHaveLength(2)
  expect(findRanges(el, '')).toHaveLength(0)
})

it('matches across inline markup but never across two blocks', () => {
  const el = dom('<p>foo <strong>bar</strong> and <a href="#">b<em>a</em>z</a></p><p>end</p><p>start</p><ul><li>one</li><li>two</li></ul>')
  expect(findRanges(el, 'foo bar').map(String)).toEqual(['foo bar'])
  expect(findRanges(el, 'and baz').map(String)).toEqual(['and baz'])
  expect(findRanges(el, 'endstart')).toHaveLength(0)
  expect(findRanges(el, 'onetwo')).toHaveLength(0)
  const [r] = findRanges(el, 'o b')
  expect(r.startContainer.textContent).toBe('foo ')
  expect(r.endContainer.textContent).toBe('bar')
})

it('skips text not on screen as conversation: button labels and hidden copies', () => {
  const el = dom('<button>needle</button><span aria-hidden="true">needle</span><div hidden>needle</div><p>needle</p>')
  const found = findRanges(el, 'needle')
  expect(found).toHaveLength(1)
  expect(found[0].startContainer.parentElement?.tagName).toBe('P')
})

it('collapses whitespace as the page does, except in pre and pre-wrap text', () => {
  const el = dom('<p>the quick foo\n  bar <em> fox</em></p><pre>a  b</pre><div style="white-space: pre-wrap">c  d</div>')
  expect(findRanges(el, 'foo bar').map(String)).toEqual(['foo\n  bar'])
  expect(findRanges(el, 'bar fox').map(String)).toEqual(['bar  fox'])
  expect(findRanges(el, 'a  b')).toHaveLength(1)
  expect(findRanges(el, 'a b')).toHaveLength(0)
  expect(findRanges(el, 'c  d')).toHaveLength(1)
  expect(findRanges(el, 'c d')).toHaveLength(0)
})

it('folds case character by character, leaving alone only one whose lower case has another length', () => {
  const el = dom('<p>İstanbul Needle ÄBC</p>')
  expect(findRanges(el, 'needle').map(String)).toEqual(['Needle'])
  expect(findRanges(el, 'İstanbul').map(String)).toEqual(['İstanbul'])
  expect(findRanges(el, 'stanbul')).toHaveLength(1)
  expect(findRanges(el, 'äbc').map(String)).toEqual(['ÄBC'])
})

it('skips code-block language labels', () => {
  const el = dom('<div><div><span data-no-find="">text</span></div><pre><code>plain text</code></pre></div>')
  expect(findRanges(el, 'text')).toHaveLength(1)
})

it('stops at the cap and says whether there were more', () => {
  const el = dom(`<p>${'x '.repeat(1500)}</p>`)
  const many = findRanges(el, 'x', 1000)
  expect([many.length, many.more]).toEqual([1000, true])
  const exact = findRanges(dom(`<p>${'x '.repeat(1000)}</p>`), 'x', 1000)
  expect([exact.length, exact.more]).toEqual([1000, false])
})

it('a match is remembered by its message (the root child) and its occurrence there', () => {
  const el = dom('<div><p>x</p></div><div><p>a x</p><p>b x c x</p></div>')
  const found = findRanges(el, 'x')
  const at = matchPositions(el, found)
  expect(at).toEqual([
    [0, 0],
    [1, 0],
    [1, 1],
    [1, 2]
  ])
  expect(nearest(at, [1, 2])).toBe(3)
  expect(nearest(at, [1, 5])).toBe(3) // gone: the last one before it
  expect(nearest(at, [0, 9])).toBe(0)
  expect(nearest(at, undefined)).toBe(0)
})
