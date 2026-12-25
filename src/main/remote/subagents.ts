// Pi's `subagent` tool as the phone shows it (ARCHITECTURE.md v14): one line per helper with the tool item, and one
// helper in full on request. The shapes are resources/pi-extensions/opm-subagents'; anything else reads as undefined,
// and the call shows as an ordinary tool.
import type { RemoteItem, RemoteSubagent, RemoteSubagentDetail } from '../../shared/remote'

type Rec = Record<string, unknown>
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined)

type Mode = NonNullable<Extract<RemoteItem, { kind: 'tool' }>['subagents']>['mode']
type State = RemoteSubagent['state']

interface Step {
  agent: string
  task: string
}
/** The call as the model made it. */
export interface SubagentCall {
  mode: Mode
  steps: Step[]
}
/** What a helper has done, from the tool's details. */
export interface Helper extends Step {
  status: 'running' | 'completed' | 'failed' | 'aborted'
  messages: Rec[]
  errorMessage?: string
  killError?: string
  stderr: string
  turns?: number
  tokens?: number
  model?: string
}

/** How the whole call stands. */
export type CallState = 'running' | 'over'

/** Pi's details carry at most this many messages of a helper (MAX_ITEMS). */
const KEPT = 20
const LINE = 200
/** Details cut a text here, and end it with … (MAX_ITEM_TEXT). */
const TEXT = 2000

const line = (s: string, max = LINE): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}
const firstLine = (s: string): string => line(s.split('\n').find((l) => l.trim()) ?? '')

const step = (v: unknown): Step | undefined => (isObj(v) && typeof v.agent === 'string' && typeof v.task === 'string' ? { agent: v.agent, task: v.task } : undefined)

export function readCall(args: unknown): SubagentCall | undefined {
  if (!isObj(args)) return undefined
  const chain = Array.isArray(args.chain) ? args.chain : []
  const tasks = Array.isArray(args.tasks) ? args.tasks : []
  const one = step(args)
  if ([one !== undefined, chain.length > 0, tasks.length > 0].filter(Boolean).length !== 1) return undefined
  if (one) return { mode: 'single', steps: [one] }
  const steps = (tasks.length ? tasks : chain).map(step)
  return steps.every((s) => s !== undefined) ? { mode: tasks.length ? 'parallel' : 'chain', steps } : undefined
}

const STATUS = new Set(['running', 'completed', 'failed', 'aborted'])
/** The helpers in a tool result's details; undefined when they aren't what this knows. */
export function readHelpers(details: unknown, call: SubagentCall): Helper[] | undefined {
  if (!isObj(details) || details.mode !== call.mode || !Array.isArray(details.results) || details.results.length > call.steps.length) return undefined
  const out: Helper[] = []
  for (const r of details.results as unknown[]) {
    const s = step(r)
    if (!s || !isObj(r) || typeof r.status !== 'string' || !STATUS.has(r.status) || !Array.isArray(r.messages)) return undefined
    const usage = isObj(r.usage) ? r.usage : {}
    out.push({
      ...s,
      status: r.status as Helper['status'],
      messages: r.messages.filter(isObj),
      errorMessage: str(r.errorMessage),
      killError: str(r.killError),
      stderr: str(r.stderr) ?? '',
      turns: count(usage.turns),
      tokens: count(usage.input),
      model: str(r.model)
    })
  }
  return out
}

function stateOf(call: SubagentCall, helpers: Helper[], i: number, tool: CallState): State {
  const h: Helper | undefined = helpers[i]
  if (h?.status === 'completed') return 'done'
  if (h?.status === 'failed') return 'failed'
  if (h?.status === 'aborted') return 'stopped'
  if (tool !== 'running') return h ? 'stopped' : 'notRun'
  // One after another: the next one is about to begin, the rest wait.
  const next = i === helpers.length && !helpers.some((x) => x.status === 'running')
  return h || call.mode !== 'chain' || next ? 'running' : 'waiting'
}

type Title = (name: string, args: unknown) => string
const stepsOf = (h: Helper, title: Title): { name: string; title: string }[] =>
  h.messages.flatMap((m) =>
    m.role === 'assistant' && Array.isArray(m.content)
      ? m.content.flatMap((b: unknown) => (isObj(b) && b.type === 'toolCall' && typeof b.name === 'string' ? [{ name: line(b.name, 60), title: title(b.name, b.arguments) }] : []))
      : []
  )

const VERBS: Record<string, string> = { bash: 'Run', powershell: 'Run' }
/** A tool's name as the phone's tool rows say it. */
const spoken = (name: string): string => VERBS[name] ?? (name.charAt(0).toUpperCase() + name.slice(1)).replace(/_/g, ' ')

/** What the helper answered, as opm-subagents' getFinalOutput finds it. */
function answerOf(h: Helper): string {
  for (const m of [...h.messages].reverse()) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const b of m.content as unknown[]) if (isObj(b) && b.type === 'text' && typeof b.text === 'string') return b.text
  }
  return ''
}

/** How much of a line of Markdown is looked at. The helper wrote it, perhaps from a web page: none of the patterns below
 * may take long, so each gets a short line with single spaces. */
const LOOK = 2 * LINE
/** The first line of Markdown that isn't a heading, without its marks; the first heading when there is nothing else. */
export function plainLine(markdown: string): string {
  const bare = (l: string): string =>
    line(
      l
        .replace(/^(?:#{1,6} |> ?|[-*+] (?:\[[ xX]\] )?|\d+[.)] )*/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/`+/g, '')
        .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
        .replace(/(^|[ (])[*_](\S(?:.*?\S)?)[*_](?=$|[ .,:;!?)])/g, '$1$2')
    )
  let heading: string | undefined
  for (const raw of markdown.split('\n')) {
    const l = raw.replace(/\s+/g, ' ').trim().slice(0, LOOK)
    if (!l || /^(?:```|~~~|[\s:|*-]+$)/.test(l)) continue // blank, a fence, a rule, a table's
    if (!/^#{1,6} /.test(l) && !/^\*\*[^*]+\*\*:?$/.test(l)) return bare(l)
    heading ??= l
  }
  return bare(heading ?? '')
}

function whyFailed(h: Helper): string | undefined {
  const m = h.errorMessage?.trim() ?? ''
  if (/^Subagent exited with code/.test(m)) return 'It ended unexpectedly'
  if (/^Failed to start subagent/.test(m)) return 'It couldn’t start'
  return firstLine(m || h.killError || h.stderr) || undefined
}

/** The tool item's `subagents`. */
export function subagentRows(call: SubagentCall, helpers: Helper[], tool: CallState, title: Title): { mode: Mode; list: RemoteSubagent[] } {
  const list = call.steps.map((s, i): RemoteSubagent => {
    const h: Helper | undefined = helpers[i]
    const state = stateOf(call, helpers, i, tool)
    // The task as the model gave it: a step's {previous} is filled in only once it begins.
    const row: RemoteSubagent = { kind: line(s.agent, 40), task: firstLine(s.task), state }
    if (!h) return row
    const last = state === 'running' || state === 'stopped' ? stepsOf(h, title).at(-1) : undefined
    const text = last ? line(`${spoken(last.name)} ${last.title}`) : state === 'done' ? plainLine(answerOf(h)) : state === 'failed' ? whyFailed(h) : undefined
    if (text) row.line = text
    return row
  })
  return { mode: call.mode, list }
}

/**
 * A helper's whole answer. Details cut a text at 2,000 characters; the tool's own answer has more of it: all of it for
 * one helper or a row's last, a section each for several at once.
 */
function fullAnswer(call: SubagentCall, helpers: Helper[], i: number, output: string): string {
  const kept = answerOf(helpers[i])
  if (kept.length < TEXT || !kept.endsWith('…')) return kept
  const start = kept.slice(0, -1)
  if (call.mode !== 'parallel') return i === call.steps.length - 1 && output.startsWith(start) ? output : kept
  const head = (n: number): string => `## ${helpers[n].agent} (${n + 1}/${helpers.length})\n\n`
  const from = output.indexOf(head(i) + start)
  if (from < 0) return kept
  const next = i + 1 < helpers.length ? output.indexOf(`\n\n${head(i + 1)}`, from + start.length) : -1
  return output.slice(from + head(i).length, next < 0 ? undefined : next)
}

/** One helper in full; `output` is the tool's own answer. */
export function subagentDetail(call: SubagentCall, helpers: Helper[], i: number, tool: CallState, output: string, title: Title): RemoteSubagentDetail | undefined {
  const s = call.steps[i] as Step | undefined
  if (!s) return undefined
  const h: Helper | undefined = helpers[i]
  const state = stateOf(call, helpers, i, tool)
  const d: RemoteSubagentDetail = { kind: line(s.agent, 40), task: h?.task ?? s.task, state, steps: h ? stepsOf(h, title) : [] }
  if (!h) return d
  if (h.messages.length >= KEPT) d.cut = true
  if (state === 'done') d.result = fullAnswer(call, helpers, i, output)
  if (state === 'failed') {
    const reason = [h.errorMessage, h.killError, h.stderr].map((t) => t?.trim()).filter(Boolean).join('\n\n')
    if (reason) d.reason = reason
  }
  if (h.turns) d.turns = h.turns
  if (h.tokens) d.tokens = h.tokens
  // Pi names a model provider/id.
  if (h.model) d.model = line(h.model.replace(/^[^/]+\//, ''), 100)
  return d
}

/** The sessions list's line for a call under way. */
export function subagentActivity({ mode, list }: { mode: Mode; list: RemoteSubagent[] }): string {
  if (mode === 'single') return line(`subagent: ${list[0].task}`, 100)
  const done = list.filter((s) => s.state === 'done').length
  if (mode === 'chain') return `subagent ${Math.max(1, list.findIndex((s) => s.state === 'running') + 1)} of ${list.length}`
  return `${list.length} subagents${done ? `, ${done} done` : ''}`
}
