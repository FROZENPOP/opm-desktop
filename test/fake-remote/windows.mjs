// What the fake computer shows when it is a Windows one: `POST /platform?v=windows`, or FAKE_REMOTE_PLATFORM=windows.
// Every string is String.raw, so a backslash here is one backslash on the wire. The odd names are there to catch a
// phone that reads a path or a command as Markdown, or loses or doubles a backslash.
const raw = String.raw

export const computer = { id: 'c-win', name: 'DESKTOP-7F3K2Q', platform: 'windows', app: '0.10.0' }

export const folders = [
  { id: 'f-1', name: 'shop', path: raw`~\Projects\shop` },
  { id: 'f-2', name: 'a very long folder name that keeps going', path: raw`D:\work\a very long folder name that keeps going` },
  { id: 'f-3', name: 'x', path: raw`\\server\share\x` },
  { id: 'f-4', name: '_client_v2_', path: raw`C:\Users\owner\source\repos\Company.Product.Web.Client\_client_v2_` }
]

const command = raw`Remove-Item -Recurse -Force "D:\work\new_builds\*_old_*"; $env:PATH = "$env:USERPROFILE\bin;%PATH%"; Write-Host "Done` + '`n' + raw`\\server\share\x"`

export const approval = {
  id: 'd-1',
  kind: 'select',
  title: `Allow powershell: ${command}`,
  options: ['Allow once', 'Allow powershell for this session', 'Deny']
}

/** Title, folder and activity by session id. s-1 has finished here: its script is a Mac's. */
export const sessions = {
  's-2': { title: 'Clear the old builds', folder: folders[0].name, activity: raw`wants to run Remove-Item "D:\work\*_old_*"` },
  's-1': { title: raw`Move C:\temp\_new_ to the share`, folder: folders[0].name, status: 'idle', open: false },
  's-3': { title: 'Write the README', folder: folders[1].name },
  's-4': { title: 'Print the labels', folder: folders[2].name },
  's-5': { title: 'Skip closed orders', folder: folders[2].name },
  's-6': { title: 'Dark theme for the shop', folder: folders[3].name }
}

export const items = [
  { id: 'w-1', kind: 'user', text: raw`Delete the old builds in D:\work\new_builds, and tell me what is in \\server\share\x.`, images: [] },
  {
    id: 'w-2', kind: 'tool', name: 'powershell', title: raw`Get-ChildItem "\\server\share\x" | Select-Object Name`, state: 'done', seconds: 0.8,
    output: ['', 'Name', '----', raw`new_table_.csv`, raw`%TEMP%\*_x_*.log`, '', ''].join('\r\n')
  },
  {
    id: 'w-3', kind: 'tool', name: 'edit', title: raw`src\cart\_total_\new\table.ts`, state: 'done', seconds: 0.1,
    change: { path: raw`src\cart\_total_\new\table.ts`, added: 4, removed: 1 }
  },
  {
    id: 'w-4', kind: 'text',
    markdown: ['The share holds two files. Next I’d clear the old builds:', '', '- `' + raw`D:\work\new_builds\*_old_*` + '`', '- `' + raw`\\server\share\x` + '`', '', '```bat', raw`del /q "%TEMP%\*_x_*.log"`, raw`echo done ^& gone`, '```'].join('\r\n')
  }
]
