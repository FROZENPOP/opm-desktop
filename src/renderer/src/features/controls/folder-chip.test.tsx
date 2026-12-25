// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { emptySession, usePiStore } from '../../store'
import { FolderChip } from './folder-chip'

afterEach(cleanup)

it('says so when the folder of the session is not known', () => {
  usePiStore.setState({ sessions: { k: emptySession('k', undefined) }, activeKey: 'k' })
  render(<FolderChip />)
  expect(screen.getByRole('button', { name: 'Folder not known' })).toBeInTheDocument()
})
