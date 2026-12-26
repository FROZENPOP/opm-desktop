// Whole computers to show instead of the fixtures' one: `POST /scene?v=NAME`, until /reset. `ago` (minutes) becomes
// `updatedAt`, and a running tool's `startedAgo` (seconds) its `startedAt`, when the scene is set.
const raw = String.raw
const DAY = 1440
const user = (id, text) => ({ id, kind: 'user', text, images: [] })
const text = (id, markdown) => ({ id, kind: 'text', markdown })
const tool = (id, name, title, more = {}) => ({ id, kind: 'tool', name, title, state: 'done', seconds: 0.1, ...more })
const session = (id, title, folder, ago, more = {}) => ({ id, title, folder, ago, open: false, status: 'idle', waiting: 0, ...more })

const quiet = [
  session('s-4', 'Group photos by month', 'photo-sorter', DAY),
  session('s-5', 'Skip duplicates when importing', 'photo-sorter', 3 * DAY, { ended: 'stopped' }),
  session('s-6', 'Dark theme for code blocks', 'notes-site', 4 * DAY)
]

/** What a phone finds after some weeks: sessions put away, and one of each way a run can end. */
const managed = {
  sessions: [
    session('s-2', 'Add a five-day forecast', 'weather-cli', 0, { open: true, status: 'running', waiting: 1, waitingFor: 'approval', activity: 'wants to run npm test' }),
    session('s-1', 'Fix the wind chill formula', 'weather-cli', 1, { open: true, status: 'running', activity: 'editing src/chill.ts' }),
    session('s-3', 'Write the README', 'weather-cli', 120),
    ...quiet,
    session('a-1', 'Read the city list from a file', 'weather-cli', 13 * DAY, { archived: true }),
    session('a-2', 'Sort by camera model', 'photo-sorter', 16 * DAY, { archived: true }),
    session('a-3', 'Move the site to a new host', 'notes-site', 23 * DAY, { archived: true }),
    session('a-4', 'Try a smaller font for notes', 'notes-site', 27 * DAY, { archived: true, ended: 'failed' })
  ]
}

const invoiceCommand = raw`dotnet test D:\work\shop\tests --filter "Invoice"`
/** A Windows computer with ordinary names; windows.mjs has the odd ones. */
const shop = {
  windows: true,
  sessions: [
    session('w-1', 'Fix the invoice totals', 'shop', 0, { open: true, status: 'running', waiting: 1, waitingFor: 'approval', activity: raw`wants to run dotnet test D:\work\shop\tests` }),
    session('w-2', 'Export orders to Excel', 'shop', 180),
    session('w-3', 'Resize product photos', 'site-tools', DAY),
    session('w-4', 'Check for broken links', 'site-tools', 3 * DAY, { ended: 'stopped' })
  ],
  snapshots: {
    'w-1': {
      items: [
        user('w1-1', 'The totals are one cent off on some invoices.'),
        tool('w1-2', 'read', raw`src\Invoice.cs`),
        tool('w1-3', 'edit', raw`src\Invoice.cs`, { change: { path: raw`src\Invoice.cs`, added: 6, removed: 2 } }),
        text('w1-4', 'Rounding now happens once, at the end. I’d like to run the tests.')
      ],
      dialogs: [{ id: 'd-w1', kind: 'select', title: `Allow powershell: ${invoiceCommand}`, options: ['Allow once', 'Allow powershell for this session', 'Deny'] }]
    },
    'w-2': {
      items: [
        user('w2-1', 'Export the orders of one month to an Excel file.'),
        tool('w2-2', 'write', raw`src\ExportOrders.cs`, { change: { path: raw`src\ExportOrders.cs`, added: 74, removed: 0 } }),
        tool('w2-3', 'powershell', 'dotnet run -- export 2026-11', { seconds: 4.2, output: 'Wrote 212 rows\r\n' }),
        text('w2-4', 'Done. The file is in `exports` and has one row per order, with the total at the bottom.\n\nRun it for another month with\n\n```powershell\ndotnet run -- export 2026-10\n```')
      ]
    }
  }
}

const scout = (task, state, line) => ({ kind: 'scout', task, state, ...(line && { line }) })
const researcher = (task, state, line) => ({ kind: 'researcher', task, state, ...(line && { line }) })
const group = (id, mode, list, more) => ({ id, kind: 'tool', name: 'subagent', title: '', state: 'done', subagents: { mode, list }, ...more })
const RESULT = ['## Files', '', '`src/import.ts` (lines 10-62): opens each photo to copy it', '', '`src/exif.ts` (lines 5-31): opens it again for the date', '', '## Start here', '', '`src/import.ts`: passing the bytes on would skip the second read.'].join('\n')
const FAR = 'Find where photos are read from disk during an import. Say which files do it, how often each photo is opened, and whether any read could be skipped.'
const about = { turns: 6, tokens: 18200, model: 'qwen3:8b' }

/** Pi's helpers in every state, each in a session of its own; `ended` holds an old conversation. */
const subagents = {
  sessions: [
    session('g-four', 'Speed up the photo import', 'photo-sorter', 0, { open: true, status: 'running', activity: '4 subagents, 1 done' }),
    session('g-chain', 'Plan the move to Node 24', 'weather-cli', 1, { open: true, status: 'running', activity: 'subagent 2 of 3' }),
    session('g-ended', 'Add a five-day forecast', 'weather-cli', 60, { ended: 'stopped' }),
    session('g-failed', 'Compare two map libraries', 'notes-site', DAY, { ended: 'failed' }),
    session('g-none', 'Find a colour for the map', 'notes-site', 2 * DAY),
    session('g-start', 'Look at the build', 'notes-site', 2, { open: true, status: 'running', activity: 'subagent' })
  ],
  snapshots: {
    'g-four': {
      items: [
        user('g4-1', 'Importing 2,000 photos takes four minutes. Find out why.'),
        text('g4-2', 'I’ll look at four parts of the import at the same time.'),
        group('g4-3', 'parallel', [
          scout('Find where photos are read from disk', 'done', 'src/import.ts (lines 10-62): opens each photo'),
          scout('Check how duplicates are detected', 'running', 'Read src/hash.ts'),
          scout('Look at how thumbnails are made', 'running', 'Grep sharp( in src'),
          researcher('Explain how the exifr package reads a file', 'failed', 'It ended unexpectedly')
        ], { state: 'running', startedAgo: 48 })
      ]
    },
    'g-chain': {
      items: [
        user('gc-1', 'What would break if we moved to Node 24?'),
        tool('gc-2', 'read', 'package.json'),
        group('gc-3', 'chain', [
          scout('List every package and its Node range', 'done', 'package.json (lines 12-34): 11 packages'),
          researcher('Explain what those two packages rely on', 'running', 'Read node_modules/sharp'),
          scout('Find where our code uses them', 'waiting')
        ], { state: 'running', startedAgo: 72 })
      ]
    },
    'g-ended': {
      items: [
        user('ge-1', 'Which parts of the code depend on the forecast?'),
        group('ge-2', 'single', [researcher('Trace who calls the forecast code', 'done', 'Three files: cli.ts, table.ts and cache.ts')], { seconds: 34 }),
        text('ge-3', 'Three files use it. Only the cache would need to change for five days.'),
        user('ge-4', 'Check the cache and its tests.'),
        group('ge-5', 'parallel', [
          researcher('Explain how the cache expires', 'failed', 'It ended unexpectedly'),
          scout('Find the tests that touch the cache', 'stopped', 'Read src/cache.test.ts')
        ], { state: 'error', stopped: true, seconds: 21, output: 'Stopped.' }),
        { id: 'ge-6', kind: 'note', text: 'Stopped.', tone: 'info' }
      ]
    },
    'g-failed': {
      items: [
        user('gf-1', 'Which map library is smaller?'),
        group('gf-2', 'chain', [researcher('Measure the first library', 'failed', 'It couldn’t start'), researcher('Measure the second library', 'notRun')], { state: 'error', seconds: 2 })
      ]
    },
    'g-none': {
      items: [
        user('gn-1', 'Which colours do other maps use?'),
        group('gn-2', 'parallel', ['one', 'two', 'three', 'four'].map((n) => researcher(`Look at map ${n}`, 'failed', 'It couldn’t start')), { state: 'error', seconds: 3 }),
        text('gn-3', 'None of the four could start.')
      ]
    },
    'g-start': { items: [user('gs-1', 'Why is the build slow?'), { id: 'gs-2', kind: 'tool', name: 'subagent', title: '', state: 'running', startedAgo: 2 }] }
  },
  details: {
    'g4-3': [
      { kind: 'scout', task: FAR, state: 'done', steps: [{ name: 'grep', title: 'readFile in src' }, { name: 'read', title: 'src/import.ts' }, { name: 'read', title: 'src/exif.ts' }], result: RESULT, ...about },
      { kind: 'scout', task: 'Check how duplicates are detected.\n\nSay what is compared.', state: 'running', cut: true, steps: [{ name: 'grep', title: 'hash in src' }, { name: 'read', title: 'src/hash.ts' }], turns: 3, tokens: 7400, model: 'qwen3:8b' },
      { kind: 'scout', task: 'Look at how thumbnails are made', state: 'running', steps: [{ name: 'grep', title: 'sharp( in src' }], turns: 1, tokens: 2100, model: 'qwen3:8b' },
      { kind: 'researcher', task: 'Explain how the exifr package reads a file', state: 'failed', steps: [], reason: 'It ended unexpectedly\n\nError: model not found', model: 'qwen3:8b' }
    ],
    'gc-3': [
      { kind: 'scout', task: 'List every package and its Node range', state: 'done', steps: [{ name: 'read', title: 'package.json' }], result: '11 packages.', ...about },
      { kind: 'researcher', task: 'Explain what those two packages rely on', state: 'running', steps: [{ name: 'read', title: 'node_modules/sharp' }], turns: 2, tokens: 900, model: 'qwen3:8b' },
      { kind: 'scout', task: 'Find where our code uses them. Say which files, and what each one does with them.', state: 'waiting', steps: [] }
    ]
  }
}

export const scenes = { managed, shop, subagents }
