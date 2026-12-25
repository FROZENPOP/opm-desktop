import { expect, it } from 'vitest'
import { titleWithoutPaths, withoutPaths } from './errors'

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
  // Someone's home folder, variables, and a path from where a drive stands.
  ['No access to ~jo/notes/a.txt now', 'No access to the file now'],
  ['No access to $HOME/a.txt or ${HOME}/b.txt', 'No access to the file or the file'],
  ['No access to %USERPROFILE%\\a.txt or $env:USERPROFILE\\b.txt', 'No access to the file or the file'],
  ['No access to %ProgramFiles(x86)%\\a.txt', 'No access to the file'],
  ['No access to C:Users\\Me\\a.txt now', 'No access to the file now'],
  ['Compare A:foo\\bar with b:foo\\bar', 'Compare A:foo\\bar with b:foo\\bar'],
  ['It costs $5/month, €/day or US$/day, ~5/6 is 50%/50%, a:b/c', 'It costs $5/month, €/day or US$/day, ~5/6 is 50%/50%, a:b/c'],
  // The home folder this computer has, with a space at the very end of a path too.
  ['No access to /Users/Jo Smith', 'No access to ~'],
  ['No access to /Users/Jo Smith, sorry', 'No access to ~, sorry'],
  ['No access to /users/jo smith/a.txt now', 'No access to the file now'],
  ['No access to file:///Users/Jo Smith/a.txt now', 'No access to the file now'],
  ['No access to /Users/Jo Smithers/a.txt now', 'No access to the file now'],
  ['No access to /Users/Jo Smith.old/a.txt now', 'No access to the file now'],
  // Of what stands between a path and a session's file only the paths go.
  ['Moved /Users/me/a.txt but kept /Users/me/b.jsonl here', 'Moved the file but kept the file here'],
  ['No access to /Users/me/a.txt, so look at b.jsonl', 'No access to the file, so look at b.jsonl'],
  ['No access to /Users/me/dir so please look at b.jsonl', 'No access to the file so please look at b.jsonl'],
  ['No access to /Users/me/a.txt see b.jsonl', 'No access to the file see b.jsonl'],
  ['No access to /Users/me/dir, see b.jsonl', 'No access to the file, see b.jsonl'],
  ['No access to /Users/me/dir or /Users/me/b.jsonl here', 'No access to the file or the file here'],
  ['No access to /Users/Some Big One/x.jsonl now', 'No access to the file now'],
  ['No access to /Users/Some One/two words more.jsonl now', 'No access to the file now'],
  ['“known.jsonl” is in use', 'the file is in use']
])('%s', (text, told) => {
  expect(withoutPaths(text, '/s/known.jsonl', '/Users/Jo Smith')).toBe(told)
})

it.each([
  ['No access to C:\\Users\\Jo Smith', 'No access to ~'],
  ['No access to c:/users/jo smith/a.txt now', 'No access to the file now'],
  ['{"path":"C:\\\\Users\\\\Jo Smith\\\\a b.txt"} failed', '{"path":the file} failed'],
  ['No access to \\\\?\\C:\\Users\\Jo Smith\\a.txt now', 'No access to the file now']
])("Windows' home folder: %s", (text, told) => {
  expect(withoutPaths(text, undefined, 'C:\\Users\\Jo Smith\\')).toBe(told)
})

it.each([
  ['Fix EACCES: permission denied, open the door', 'Fix EACCES: permission denied, open the door'],
  ['/Users/me/shop/notes.md', '…/notes.md'],
  ['Tidy /Users/me/shop/ and/or C:\\Work\\b.txt, then rest', 'Tidy …/shop and/or …/b.txt, then rest'],
  ['Look at ~/a.txt and /Users/Jo Smith/x/b.txt', 'Look at …/a.txt and …/b.txt'],
  ['What is in /Users/Jo Smith', 'What is in ~'],
  ['Read /Users/Ann Lee/My Files/plan.txt again', 'Read …/plan.txt again'],
  ['Look at C:\\Users\\Ann Lee\\My Files\\plan.txt', 'Look at …/plan.txt'],
  ['Read /srv/shop and/or /srv/a.txt TCP/IP, /srv/b, A/B', 'Read …/shop and/or …/a.txt TCP/IP, …/b, A/B'],
  ['/review TCP/IP and x', '/review TCP/IP and x'],
  ['See FILE:///srv/a.txt, d:\\b.txt, d:my\\c.txt and $ENV:HOME\\d.txt', 'See …/a.txt, …/b.txt, …/c.txt and …/d.txt'],
  ['/review the code, 1/2', '/review the code, 1/2'],
  ['See https://example.com/a and src/x.ts', 'See https://example.com/a and src/x.ts']
])('a title: %s', (title, told) => {
  expect(titleWithoutPaths(title, '/Users/Jo Smith')).toBe(told)
})

it('no home folder known, or the whole disk: nothing is taken for it', () => {
  for (const home of ['', '/', '\\']) expect(withoutPaths('1 / 2 and a/b', undefined, home)).toBe('1 / 2 and a/b')
})

it.each([
  ['paths', '/a b '],
  ['words after a path', '/a ' + 'b '],
  ['capitals after a path', '/a B/c '],
  ['capitals without a slash', '/a ' + 'B '],
  ['homes', '~a'],
  ['variables', '$a%a%'],
  ['drives', 'a:b'],
  ['slashes', '-/'],
  ['quotes', '"/a '],
  ['spaces', '/a' + ' '.repeat(200)]
])('hostile %s take no time', (_what, piece) => {
  const texts = [piece.repeat(1000), `/a ${piece.slice(3)}`.padEnd(2000, piece.slice(-2))]
  const at = performance.now()
  for (const t of texts) {
    withoutPaths(t, '/s/known.jsonl', '/Users/Jo Smith')
    titleWithoutPaths(t, '/Users/Jo Smith')
  }
  expect(performance.now() - at).toBeLessThan(300)
})
