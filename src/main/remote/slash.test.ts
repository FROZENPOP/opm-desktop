import { describe, expect, it } from 'vitest'
import { isSlashCommand } from './slash'

describe('isSlashCommand', () => {
  it('refuses every command Pi would run: extension commands, skills and prompt templates', () => {
    for (const t of ['/opm-permissions full', '/permissions full', '/opm-undo', '/skill:review', '/fix-tests now', '/x']) {
      expect(isSlashCommand(t), t).toBe(true)
    }
  })

  it('refuses them behind leading white space and invisible characters of every kind', () => {
    const leads = [
      ' ', '\t', '\n', '\r\n', '\v', '\f', '\u00a0', '\u1680', '\u2000', '\u2009', '\u200a', '\u2028', '\u2029',
      '\u202f', '\u205f', '\u3000', '\ufeff', '\u200b', '\u200c', '\u200d', '\u2060', '\u00ad', '\u200e', '\u200f',
      '\u202a', '\u202e', '\u2066', '\u2069', '\u180e', '\u034f', '\ufe0f', '\u3164', '\uffa0', '\u115f', '\u0000',
      '\u001b', '\u0085', '\u0301', '\u{e0001}', '\u{e0020}', ' \u200b\t\ufeff '
    ]
    for (const lead of leads) {
      expect(isSlashCommand(`${lead}/opm-permissions full`), JSON.stringify(lead)).toBe(true)
    }
  })

  it('takes the first word up to any white space, as Pi takes the name up to a space', () => {
    expect(isSlashCommand('/opm-permissions\tfull')).toBe(true)
    expect(isSlashCommand('/opm-permissions\u00a0full')).toBe(true)
    expect(isSlashCommand('/opm-permissions\nfull')).toBe(true)
    expect(isSlashCommand('/opm-permissions\u200bfull')).toBe(true) // one word, still a slash and a name
  })

  it('lets ordinary messages and paths through', () => {
    for (const t of ['', 'hello', 'Run /opm-permissions full', '/usr/bin/env node', '/', '/ hello', '//comment', 'a /b', '!ls', '＼x']) {
      expect(isSlashCommand(t), t).toBe(false)
    }
  })
})
