import { expect, it } from 'vitest'
import { withoutPaths } from './errors'

it.each([
  ["EACCES: permission denied, open '/Users/me/.pi/2026_x.jsonl'", 'permission denied (EACCES)'],
  ["EPERM: operation not permitted, rename 'C:\\Users\\Me\\a.jsonl' -> 'C:\\b.jsonl'", 'operation not permitted (EPERM)'],
  ["Couldn't move it: EBUSY: resource busy or locked, unlink '/x/it's here.jsonl'", "Couldn't move it: resource busy or locked (EBUSY)"],
  ['No access to "~/My Files/a b.jsonl".', 'No access to the file.'],
  ['No access to /Users/Some One/x y.jsonl now', 'No access to the file now'],
  ['No access to C:\\Sessions\\x (locked)', 'No access to the file (locked)'],
  ['Nothing here and/or there, 1/2 done', 'Nothing here and/or there, 1/2 done'],
  ['“known.jsonl” is in use', 'the file is in use']
])('%s', (text, told) => {
  expect(withoutPaths(text, '/s/known.jsonl')).toBe(told)
})
