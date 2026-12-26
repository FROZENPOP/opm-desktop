// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { emptySession, usePiStore } from '../../store'
import { FolderChip } from './folder-chip'
import { rememberFolder } from './memory'

afterEach(cleanup)

it('says so when the folder of the session is not known', () => {
  usePiStore.setState({ sessions: { k: emptySession('k', undefined) }, activeKey: 'k' })
  render(<FolderChip />)
  expect(screen.getByRole('button', { name: 'Folder not known' })).toBeInTheDocument()
})

it('hidden characters in the name of a folder are spelled out, here and among the recent ones', async () => {
  const rlo = String.fromCodePoint(0x202e)
  rememberFolder(`/w/old${rlo}one`)
  usePiStore.setState({ sessions: { k: emptySession('k', `/w/bidi${rlo}gnp.exe`) }, activeKey: 'k' })
  render(<FolderChip />)
  await userEvent.click(screen.getByRole('button', { name: /bidi⟨U\+202E⟩gnp\.exe/ }))
  expect(document.body).toHaveTextContent('old⟨U+202E⟩one')
  expect(document.body.innerHTML).not.toContain(rlo)
})
