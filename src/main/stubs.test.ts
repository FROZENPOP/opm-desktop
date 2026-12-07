import { describe, expect, it } from 'vitest'
import { deleteSession, listSessions, renameSession } from './sessions'
import { readFile } from './files'

describe('stub modules', () => {
  it('listSessions resolves []', async () => {
    expect(await listSessions()).toEqual([])
  })
  it('rename/delete reject with a readable message', async () => {
    await expect(renameSession('a', 'b')).rejects.toThrow('Not implemented yet')
    await expect(deleteSession('a')).rejects.toThrow('Not implemented yet')
  })
  it('readFile returns an error value instead of throwing', async () => {
    expect(await readFile('.', 'x')).toEqual({ error: 'Not implemented yet' })
  })
})
