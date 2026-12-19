// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { findRanges, sameMatch } from './find-matches'

const dom = (html: string): HTMLElement => {
  const el = document.createElement('div')
  el.innerHTML = html
  document.body.replaceChildren(el)
  return el
}

it('ignores case and finds every match without overlap', () => {
  const el = dom('<p>Foo foo FOO fofoo</p>')
  expect(findRanges(el, 'foo').map(String)).toEqual(['Foo', 'foo', 'FOO', 'foo'])
  expect(findRanges(el, 'aa')).toEqual([])
  expect(findRanges(dom('<p>aaaa</p>'), 'aa')).toHaveLength(2)
  expect(findRanges(el, '')).toEqual([])
})

it('matches across inline markup but never across two blocks', () => {
  const el = dom('<p>foo <strong>bar</strong> and <a href="#">b<em>a</em>z</a></p><p>end</p><p>start</p><ul><li>one</li><li>two</li></ul>')
  expect(findRanges(el, 'foo bar').map(String)).toEqual(['foo bar'])
  expect(findRanges(el, 'and baz').map(String)).toEqual(['and baz'])
  expect(findRanges(el, 'endstart')).toEqual([])
  expect(findRanges(el, 'onetwo')).toEqual([])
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

it('keeps the same match, or the next one after where it was', () => {
  const el = dom('<p>a x b x c x</p>')
  const before = findRanges(el, 'x')
  expect(sameMatch(findRanges(el, 'x'), before[1])).toBe(1)
  expect(sameMatch(findRanges(el, 'x'), undefined)).toBe(0)
  const p = el.querySelector('p')!
  p.append(' x') // new text after: the current match stays the second
  expect(sameMatch(findRanges(el, 'x'), before[1])).toBe(1)
})
