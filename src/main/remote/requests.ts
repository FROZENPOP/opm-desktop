// Every field from the phone is checked here, at the boundary, before anything acts on it.
import { REMOTE_KEY, REMOTE_LIMITS, type RemoteAnswer, type RemoteRequest, type RemoteRequestType } from '../../shared/remote'

const ID_MAX = 128
const SHORT_MAX = 256

export type Parsed =
  | { ok: true; req: RemoteRequest }
  /** `id` when the request had a usable one, so the reply can name it; without one the connection is closed. */
  | { ok: false; id?: string; message: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

class Bad extends Error {}
const bad = (message: string): never => {
  throw new Bad(message)
}

const shortStr = (v: unknown, what: string, max = SHORT_MAX): string =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : bad(`${what} is missing or too long.`)
const id = (v: unknown, what: string): string => shortStr(v, what, ID_MAX)
const optId = (v: unknown, what: string): string | undefined => (v === undefined ? undefined : id(v, what))
const protocol = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : bad('The protocol version is missing.'))

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/** Size in bytes of valid base64, or undefined. Checked before anything decodes it. */
export function base64Bytes(data: string): number | undefined {
  if (data.length % 4 !== 0 || !BASE64.test(data)) return undefined
  const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return (data.length / 4) * 3 - pad
}

const MAGIC: Record<'image/jpeg' | 'image/png', number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
}

function images(v: unknown): { mimeType: 'image/jpeg' | 'image/png'; data: string }[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.length > REMOTE_LIMITS.images) bad(`At most ${REMOTE_LIMITS.images} photos can be sent at once.`)
  return (v as unknown[]).map((img) => {
    if (!isObj(img)) return bad('A photo is malformed.')
    const mimeType = img.mimeType === 'image/jpeg' || img.mimeType === 'image/png' ? img.mimeType : bad('Photos must be JPEG or PNG.')
    const data = typeof img.data === 'string' ? img.data : bad('A photo is malformed.')
    const size = base64Bytes(data)
    if (size === undefined || size === 0) bad('A photo is malformed.')
    if ((size as number) > REMOTE_LIMITS.imageBytes) bad('A photo is over 5 MB.')
    const head = Buffer.from(data.slice(0, 16), 'base64')
    if (!MAGIC[mimeType].every((b, i) => head[i] === b)) bad(`A photo isn't the ${mimeType === 'image/png' ? 'PNG' : 'JPEG'} it says it is.`)
    return { mimeType, data }
  })
}

export const NAME_MAX = 200
/** One line of 1 to 200 characters. */
function sessionName(v: unknown): string {
  if (typeof v !== 'string') return bad('The name is missing.')
  const name = v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim()
  if (!name) return bad('A session needs a name.')
  return [...name].length <= NAME_MAX ? name : bad(`A name can be at most ${NAME_MAX} characters.`)
}

const messageKey = (v: unknown): string => (typeof v === 'string' && REMOTE_KEY.test(v) ? v : bad("A message's key must be 16 to 64 letters, digits, - or _."))

function answer(v: unknown): RemoteAnswer {
  if (!isObj(v)) return bad('The answer is malformed.')
  const keys = Object.keys(v)
  if (keys.length !== 1) return bad('The answer is malformed.')
  if (typeof v.value === 'string' && v.value.length <= REMOTE_LIMITS.text) return { value: v.value }
  if (typeof v.confirmed === 'boolean') return { confirmed: v.confirmed }
  if (v.cancelled === true) return { cancelled: true }
  return bad('The answer is malformed.')
}

const TYPES: readonly RemoteRequestType[] = [
  'hello', 'pair', 'sessions', 'folders', 'models', 'start', 'watch', 'unwatch', 'history', 'send', 'stop', 'setModel',
  'answer', 'changes', 'image', 'rename', 'archive', 'unarchive', 'delete', 'subagent', 'fates'
]
const isType = (v: unknown): v is RemoteRequestType => typeof v === 'string' && (TYPES as readonly string[]).includes(v)

/** One text frame from the phone, checked field by field. Unknown fields are ignored, as the protocol says. */
export function parseRequest(text: string): Parsed {
  let msg: unknown
  try {
    msg = JSON.parse(text)
  } catch {
    return { ok: false, message: 'The message is not JSON.' }
  }
  if (!isObj(msg)) return { ok: false, message: 'The message is not a JSON object.' }
  const rid = typeof msg.id === 'string' && msg.id.length > 0 && msg.id.length <= ID_MAX ? msg.id : undefined
  if (rid === undefined) return { ok: false, message: 'The request has no id.' }
  if (!isType(msg.t)) return { ok: false, id: rid, message: 'This computer does not know that request.' }
  const m = msg
  try {
    const req = ((): RemoteRequest => {
      switch (m.t) {
        case 'hello':
          return { t: 'hello', id: rid, protocol: protocol(m.protocol), app: shortStr(m.app, 'The app version', 64), token: shortStr(m.token, 'The token') }
        case 'pair':
          return {
            t: 'pair',
            id: rid,
            protocol: protocol(m.protocol),
            app: shortStr(m.app, 'The app version', 64),
            code: shortStr(m.code, 'The pairing code'),
            phone: shortStr(m.phone, "The phone's name")
          }
        case 'sessions':
        case 'folders':
        case 'models':
        case 'unwatch':
          return { t: m.t, id: rid }
        case 'start':
          return { t: 'start', id: rid, folder: id(m.folder, 'The folder'), model: optId(m.model, 'The model') }
        case 'watch': {
          const after = m.after === undefined ? undefined : Number.isSafeInteger(m.after) && (m.after as number) >= 0 ? (m.after as number) : bad('`after` must be a whole number.')
          return { t: 'watch', id: rid, session: id(m.session, 'The session'), epoch: optId(m.epoch, 'The epoch'), after }
        }
        case 'history':
          return { t: 'history', id: rid, session: id(m.session, 'The session'), before: id(m.before, 'The item') }
        case 'send': {
          if (typeof m.text !== 'string') bad('The message has no text.')
          if ((m.text as string).length > REMOTE_LIMITS.text) bad(`A message can be at most ${REMOTE_LIMITS.text.toLocaleString('en-US')} characters.`)
          const mode = m.mode === 'prompt' || m.mode === 'steer' || m.mode === 'followUp' ? m.mode : bad('The send mode must be prompt, steer or followUp.')
          return { t: 'send', id: rid, session: id(m.session, 'The session'), key: m.key === undefined ? undefined : messageKey(m.key), epoch: optId(m.epoch, 'The epoch'), text: m.text as string, images: images(m.images), mode }
        }
        case 'fates': {
          const keys = Array.isArray(m.keys) && m.keys.length <= REMOTE_LIMITS.keys ? (m.keys as unknown[]) : bad(`Up to ${REMOTE_LIMITS.keys} keys can be asked for at once.`)
          return { t: 'fates', id: rid, keys: keys.map(messageKey) }
        }
        case 'stop':
        case 'changes':
        case 'archive':
        case 'unarchive':
        case 'delete':
          return { t: m.t, id: rid, session: id(m.session, 'The session') }
        case 'rename':
          return { t: 'rename', id: rid, session: id(m.session, 'The session'), name: sessionName(m.name) }
        case 'setModel':
          return { t: 'setModel', id: rid, session: id(m.session, 'The session'), model: id(m.model, 'The model') }
        case 'answer':
          return { t: 'answer', id: rid, session: id(m.session, 'The session'), dialog: id(m.dialog, 'The dialog'), answer: answer(m.answer) }
        case 'subagent': {
          const index = Number.isSafeInteger(m.index) && (m.index as number) >= 0 ? (m.index as number) : bad('`index` must be a whole number.')
          return { t: 'subagent', id: rid, session: id(m.session, 'The session'), item: id(m.item, 'The item'), index }
        }
        case 'image':
          return { t: 'image', id: rid, session: id(m.session, 'The session'), image: id(m.image, 'The image') }
        default:
          return bad('This computer does not know that request.')
      }
    })()
    return { ok: true, req }
  } catch (e) {
    if (e instanceof Bad) return { ok: false, id: rid, message: e.message }
    throw e
  }
}
