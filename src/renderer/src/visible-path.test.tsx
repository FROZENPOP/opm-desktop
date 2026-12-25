// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { VisiblePath } from './visible-path'

afterEach(cleanup)

it.each([
  ['/a/b c', '/a/b c'],
  ['/w/שלום/مرحبا/x', '/<bdi>w</bdi>/<bdi>שלום</bdi>/<bdi>مرحبا</bdi>/<bdi>x</bdi>'],
  ['C:\\שלום\\', '<bdi>C:</bdi>\\<bdi>שלום</bdi>\\'],
  ['/ש\u202em', '/<bdi>ש<bdi dir="ltr">⟨U+202E⟩</bdi>m</bdi>']
])('%j: each name on its own when one is read from right to left; the text is the same', (path, html) => {
  const { container } = render(<VisiblePath path={path} />)
  expect(container.innerHTML).toBe(html)
  expect(container.textContent).toBe(path.replace('\u202e', '⟨U+202E⟩'))
})
