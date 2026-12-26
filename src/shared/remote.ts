// The protocol between OPM Desktop and the iPhone app (ARCHITECTURE.md, v13). Types plus constants, no imports: the
// phone's copy is ios/OPMRemote/Model. App Store versions lag behind the desktop, so: only add, never change or remove
// a field within a protocol version, and both sides ignore message types, item kinds and fields they don't know.

export const REMOTE_PROTOCOL = 1
export const REMOTE_PORT = 47615
/** Close codes the phone tells apart from a lost connection. */
export const RemoteClose = { unauthorized: 4001, removed: 4002, off: 4003, tooMany: 4004 } as const

export const REMOTE_LIMITS = {
  messageBytes: 20 * 1024 * 1024,
  connections: 4,
  requestsPerSecond: 30,
  text: 100_000,
  images: 6,
  imageBytes: 5 * 1024 * 1024,
  outputChars: 8_000,
  snapshotItems: 200,
  replay: 2_000,
  diffLines: 5_000,
  /** Keys in one `fates` request. */
  keys: 100
} as const

/** What the QR code holds, as JSON text. `code` is base64url of 32 random bytes: one use, 2 minutes. */
export interface PairingCode {
  v: typeof REMOTE_PROTOCOL
  host: string
  port: number
  /** The computer's name, shown on the phone. */
  name: string
  code: string
}

export interface RemoteComputer {
  /** Random, made once per install, so the phone knows a computer whose address changed. */
  id: string
  name: string
  platform: 'mac' | 'windows'
  /** OPM Desktop's version. */
  app: string
  /** What this computer can do beyond the first version (v14). The phone leaves out what isn't listed. */
  features?: RemoteFeature[]
}

/** `manage`: rename, archive, unarchive and delete. `subagents`: the `subagent` request. `messageKeys`: `key` in `send`,
 * `keys` in the answer of `stop`, and `fates`, asked and pushed. */
export type RemoteFeature = 'manage' | 'subagents' | 'messageKeys'

/** A message's key: 16 to 64 of A-Z a-z 0-9 _ -, made at random by the phone, one for each message and never used again. */
export const REMOTE_KEY = /^[A-Za-z0-9_-]{16,64}$/

/**
 * What became of a message sent with a key. `waiting`: no last word yet, it is on its way to Pi, in its queue or just out
 * of it. The other three are last words and never change:
 * `taken`: it is in the conversation, or an extension of Pi dealt with it.
 * `returned`: it is not, and never will be. A stop, or whoever took it out of the queue, has its text; or Pi ended first,
 * or went on in another conversation. Also a message with photos that the computer's window sent on without them, as it
 * does when it takes another message out of the queue.
 * `unknown`: this computer never had the key (its `send` was refused, or never arrived), had it too long ago, or can't
 * tell, as when Pi ended by itself in the middle of a run.
 */
export type RemoteFate = 'waiting' | 'taken' | 'returned' | 'unknown'

export type RemoteStatus = 'idle' | 'running' | 'compacting' | 'retrying' | 'exited'

/** Ids of sessions, folders, models, items, images and dialogs are opaque: main hands them out, the phone sends them back. */
export interface RemoteSession {
  id: string
  title: string
  folder: string
  updatedAt: number
  /** Its Pi is running. `status` is 'idle' when not. */
  open: boolean
  status: RemoteStatus
  /** Dialogs waiting for an answer. */
  waiting: number
  /** One short line: the running tool, or what it asks for ("wants to run npm test", or the question itself). */
  activity?: string
  /** Put away: listed on its own. Sending a message brings it back. */
  archived?: true
  /** How its last run ended, when not normally. */
  ended?: 'stopped' | 'failed'
  /** With `waiting`: a tool call to allow, or a question. */
  waitingFor?: 'approval' | 'question'
}

export interface RemoteFolder {
  id: string
  name: string
  /** With the home folder shown as ~. For display only. */
  path: string
  lastUsed: number
}

export interface RemoteModel {
  id: string
  name: string
  provider: string
  images: boolean
}

export interface RemoteImageRef {
  id: string
  mimeType: string
}

/** One row of the conversation. `id` is stable for the session's life; order is the order of the list. */
export type RemoteItem =
  | { id: string; kind: 'user'; text: string; images: RemoteImageRef[] }
  | { id: string; kind: 'text'; markdown: string }
  | { id: string; kind: 'thinking'; text: string; seconds?: number }
  | {
      id: string
      kind: 'tool'
      /** Pi's tool name: read, edit, write, bash, … */
      name: string
      /** One line: the path or command. */
      title: string
      state: 'running' | 'done' | 'error'
      /** With 'error': the run was stopped, nothing failed. */
      stopped?: true
      /** When it began, by the computer's clock; compare with the snapshot's `now`. */
      startedAt?: number
      seconds?: number
      /** The last `outputChars` characters. */
      output?: string
      change?: { path: string; added: number; removed: number }
      /** Only on Pi's `subagent` tool. */
      subagents?: { mode: 'single' | 'chain' | 'parallel'; list: RemoteSubagent[] }
    }
  | { id: string; kind: 'note'; text: string; tone: 'info' | 'error' }

/** One helper of a `subagent` call, in the call's order. A chain lists every step from the start. */
export interface RemoteSubagent {
  /** The agent: scout, researcher. */
  kind: string
  /** The task's first line, at most 200 characters. */
  task: string
  /** `waiting`: an earlier step still runs. `notRun`: an earlier step failed or was stopped. */
  state: 'waiting' | 'running' | 'done' | 'failed' | 'stopped' | 'notRun'
  /** One line, at most 200 characters: the last tool and its subject, the result's first line, or why it failed. */
  line?: string
}

export interface RemoteSubagentDetail {
  kind: string
  /** In full. */
  task: string
  state: RemoteSubagent['state']
  /** The tools it used, oldest first, as far as Pi keeps them. */
  steps: { name: string; title: string }[]
  /** Earlier steps aren't kept. */
  cut?: true
  /** Markdown, once done. */
  result?: string
  /** Why it failed, in full. */
  reason?: string
  turns?: number
  /** Tokens read. */
  tokens?: number
  model?: string
}

/** Pi's extension dialogs, text in full: the phone must be able to show all of what it approves. */
export type RemoteDialog =
  | { id: string; kind: 'select'; title: string; options: string[] }
  | { id: string; kind: 'confirm'; title: string; message: string }
  | { id: string; kind: 'input'; title: string; placeholder?: string }
  | { id: string; kind: 'editor'; title: string; text?: string }

export type RemoteAnswer = { value: string } | { confirmed: boolean } | { cancelled: true }

/** The open session's changing facts. */
export interface RemoteState {
  title: string
  folder: string
  status: RemoteStatus
  model?: RemoteModel
  /** 0 to 1. */
  contextUsed?: number
  tokensPerSecond?: number
  queue: { steering: string[]; followUp: string[] }
}

export type RemoteOp =
  /** Replace the item with this id, or add it at the end. */
  | { op: 'put'; item: RemoteItem }
  /** Add to the end of a text item's markdown, a thinking item's text or a tool item's output. */
  | { op: 'append'; id: string; text: string }
  | { op: 'drop'; id: string }
  | { op: 'state'; state: RemoteState }
  | { op: 'dialog'; dialog: RemoteDialog }
  /** Answered here or on the computer, or no longer asked. */
  | { op: 'dialogGone'; id: string }

export interface RemoteDiffLine {
  kind: 'same' | 'add' | 'del'
  /** Line number in the new file, or in the old one for 'del'. */
  n?: number
  text: string
}

export interface RemoteFileChange {
  /** Relative to the session's folder when inside it. */
  path: string
  added: number
  removed: number
  /** One per edit, oldest first; `item` is its tool item. */
  edits: { item: string; lines: RemoteDiffLine[] }[]
  /** Lines were left out (`diffLines`). */
  cut?: boolean
}

// ---- Phone to computer. Every request has an id, unique per connection, and gets exactly one reply.

export interface RemoteRequests {
  /** First message of a paired phone. */
  hello: { in: { protocol: number; app: string; token: string }; out: { protocol: number; computer: RemoteComputer } }
  /** First message of a new phone. Answers once the person at the computer has chosen; then the phone is connected. */
  pair: { in: { protocol: number; app: string; code: string; phone: string }; out: { token: string; protocol: number; computer: RemoteComputer } }
  /** Also starts `sessions` pushes for this connection. */
  sessions: { in: object; out: { sessions: RemoteSession[] } }
  /** Folders that hold a session and still exist, last used first. */
  folders: { in: object; out: { folders: RemoteFolder[] } }
  models: { in: object; out: { models: RemoteModel[]; current?: string } }
  start: { in: { folder: string; model?: string }; out: { session: string } }
  /** Opens the session if it isn't open. A `snapshot` or the missed `update`s follow the reply. One per connection: a new
   * watch replaces the last. `epoch` and `after` are the last ones the phone saw. */
  watch: { in: { session: string; epoch?: string; after?: number }; out: object }
  unwatch: { in: object; out: object }
  /** The items just before `before`, oldest first. */
  history: { in: { session: string; before: string }; out: { items: RemoteItem[]; more: boolean } }
  /** `prompt` when idle; `steer` or `followUp` while running. A message that is a slash command is refused. `epoch`: of
   * the snapshot that is shown. When Pi went on in another conversation since, the message is refused (`failed`); a new
   * epoch of the same conversation is no reason. `key`: the same one again is answered as the first was, once that is
   * known, and nothing is sent twice, whatever else the request holds. A refused send frees its key. */
  send: {
    in: { session: string; key?: string; epoch?: string; text: string; images?: { mimeType: 'image/jpeg' | 'image/png'; data: string }[]; mode: 'prompt' | 'steer' | 'followUp' }
    out: object
  }
  /** `queued`: the texts of the messages Pi still held and now won't get, steering first, for the phone to put back in its
   * box. One for each message, as in the state's `queue`: '' for one of photos only. Left out when none waited. A message
   * that was answered `failed` because of this stop isn't in it. `keys`: as long as `queued`, for each text this phone's
   * key of that message, which is `returned`; null for a message of the window, of another phone or without a key. */
  stop: { in: { session: string }; out: { queued?: string[]; keys?: (string | null)[] } }
  /** What became of messages this phone sent, in any session, open or not: one entry for each key asked for. Another
   * phone's key is `unknown`. At most `keys` of them. */
  fates: { in: { keys: string[] }; out: { fates: Record<string, RemoteFate> } }
  /** The four below work on open and closed sessions, and asking twice does no harm. All but `rename` refuse a session
   * that works or waits for an answer (`busy`). */
  rename: { in: { session: string; name: string }; out: object }
  archive: { in: { session: string }; out: object }
  unarchive: { in: { session: string }; out: object }
  /** Closes it and moves its file to the Trash or the Recycle Bin, never further. */
  delete: { in: { session: string }; out: object }
  setModel: { in: { session: string; model: string }; out: object }
  answer: { in: { session: string; dialog: string; answer: RemoteAnswer }; out: object }
  changes: { in: { session: string }; out: { files: RemoteFileChange[] } }
  /** One helper of the tool item `item`; `index` counts from 0. Asked again when that item changes. */
  subagent: { in: { session: string; item: string; index: number }; out: RemoteSubagentDetail }
  /** `data` is base64. */
  image: { in: { session: string; image: string }; out: { mimeType: string; data: string } }
}

export type RemoteRequestType = keyof RemoteRequests
export type RemoteRequest = { [K in RemoteRequestType]: { t: K; id: string } & RemoteRequests[K]['in'] }[RemoteRequestType]

export type RemoteErrorCode =
  /** The phone's app is too old for this computer, or the other way round. */
  | 'update-phone'
  | 'update-computer'
  /** Unknown token: pair again. */
  | 'unauthorized'
  /** The pairing code was used, wrong or too old. */
  | 'code-expired'
  /** Don't allow was chosen, or nobody answered. */
  | 'denied'
  | 'not-found'
  | 'already-answered'
  | 'invalid'
  /** The session works or waits for an answer: stop it first. */
  | 'busy'
  | 'too-many'
  | 'failed'

// ---- Computer to phone.

export type RemoteReply =
  | { t: 'ok'; id: string; data: unknown }
  /** `message` is a sentence the phone can show as it is. */
  | { t: 'error'; id: string; code: RemoteErrorCode; message: string }

export type RemotePush =
  /** The whole list, whenever it changes. */
  | { t: 'sessions'; sessions: RemoteSession[] }
  /** Everything the phone needs to show the session. `seq` goes up by one per update; `epoch` changes when the
   * numbering starts again. `more`: older items exist (`history`). `now`: the computer's clock when it was sent. */
  | { t: 'snapshot'; session: string; epoch: string; seq: number; now?: number; state: RemoteState; items: RemoteItem[]; more: boolean; dialogs: RemoteDialog[] }
  | { t: 'update'; session: string; epoch: string; seq: number; ops: RemoteOp[] }
  /** The last word on messages this phone sent, as each is known, whichever session it watches. Not those that the answer
   * of its own `stop` names. In no fixed order with `update`s. After a lost link the phone asks (`fates`). */
  | { t: 'fates'; fates: Record<string, RemoteFate> }
  /** The watched session was closed on the computer, or its Pi died (`message` says why). */
  | { t: 'ended'; session: string; message?: string }

export type RemoteMessage = RemoteReply | RemotePush
