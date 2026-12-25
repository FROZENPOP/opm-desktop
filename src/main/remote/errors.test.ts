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
  ['See https://example.com/a/b, src/main/x.ts, ../up/y, ./here, café/bar or 2026/12/25', 'See https://example.com/a/b, src/main/x.ts, ../up/y, ./here, café/bar or 2026/12/25'],
  ['caf\u0065\u0301/bar', 'caf\u0065\u0301/bar'],
  // Addresses, brackets, key=value, and right behind a colon.
  ['No access to file:///Users/me/a%20b.txt now', 'No access to the file now'],
  ['No access to file:///C:/Users/Me/a.txt', 'No access to the file'],
  ['No access to FILE://server/share/a.txt.', 'No access to the file.'],
  ['No access to file:/Users/me/a', 'No access to the file'],
  ['No access to file:///s/known.jsonl now', 'No access to the file now'],
  ['No access [/Users/me/a.txt], sorry', 'No access [the file], sorry'],
  ['No access (in /Users/me/a.txt).', 'No access (in the file).'],
  ['No access <C:\\Users\\Me\\a.txt>', 'No access <the file>'],
  ['open failed path=/Users/me/a.txt code=5', 'open failed path=the file code=5'],
  ['open failed path=C:\\Users\\Me\\a.txt, code=5', 'open failed path=the file, code=5'],
  ['open failed path=~/notes/a.txt', 'open failed path=the file'],
  ['{"path":"/Users/me/a.txt"}', '{"path":the file}'],
  ['failed:/Users/me/a.txt', 'failed:the file'],
  ['failed:C:/Users/Me/a.txt', 'failed:the file'],
  // Shares, and Windows' long form of a path.
  ['No access to \\\\server\\share\\a.txt now', 'No access to the file now'],
  ['No access to //server/share/a.txt now', 'No access to the file now'],
  ['No access to "\\\\server\\My Share\\a.txt" now', 'No access to the file now'],
  ['failed:\\\\server\\share', 'failed:the file'],
  ['No access to \\\\?\\C:\\Users\\Me\\a.txt', 'No access to the file'],
  ['No access to \\\\?\\UNC\\server\\share\\a.jsonl', 'No access to the file'],
  // A folder with a space in its name.
  ['No access to C:\\Users\\Some One\\a.txt now', 'No access to the file now'],
  ['No access [/Users/Some One/a.txt] now', 'No access [the file] now'],
  ['“known.jsonl” is in use', 'the file is in use']
])('%s', (text, told) => {
  expect(withoutPaths(text, '/s/known.jsonl')).toBe(told)
})
