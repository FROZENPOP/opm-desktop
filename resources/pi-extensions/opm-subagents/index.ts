/**
 * opm-subagents: a `subagent` tool that hands a search or research job to a read-only helper agent
 * running in a child Pi with its own clean context. Modes single, chain (one child at a time) and parallel
 * (up to 4 children at once).
 *
 * Adapted from Pi's example examples/extensions/subagent (@earendil-works/pi-coding-agent 1.8.0),
 * which is under the MIT licence:
 *
 *   Copyright (c) Mario Zechner
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 *   associated documentation files (the "Software"), to deal in the Software without restriction,
 *   including without limitation the rights to use, copy, modify, merge, publish, distribute,
 *   sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all copies or
 *   substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 *   NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 *   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 *   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 *
 * Changes: parallel mode capped at 4 tasks, all started at once, each section given an equal share of the
 * output cap; no user/project agent scopes (agents come only from ./agents), no TUI renderers, children
 * spawned as process.execPath + Pi's CLI script with shell: false, no discovered extensions or
 * project-local files, and only opm-permissions at read-only, one call's children at a time, the process
 * tree killed on abort, tasks capped at 8,000 characters, progress updates bounded.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI, JsonAgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { killMacTree } from '../opm-kill-tree'

type Message = Extract<JsonAgentSessionEvent, { type: 'message_end' }>['message']

const AGENTS_DIR = fileURLToPath(new URL('./agents', import.meta.url))
const PERMISSIONS_EXT = fileURLToPath(new URL('../opm-permissions.ts', import.meta.url))
/** The task goes on the child's command line, which Windows caps near 32K. */
export const MAX_TASK = 8000
/** Progress updates carry at most this many of the child's latest transcript items, each text cut to MAX_ITEM_TEXT. */
const MAX_ITEMS = 20
const MAX_ITEM_TEXT = 2000
const MAX_LINES = 2000
const MAX_BYTES = 50 * 1024
const STDERR_TAIL = 4000
const KILL_GRACE_MS = 5000
/** {previous} goes on the next child's command line; Windows caps that near 32K. */
const MAX_PREVIOUS = 8000
// ponytail: 4 is for one local GPU; the model server queues what it can't answer at once. Raise it for a bigger server.
export const MAX_PARALLEL = 4

export interface AgentConfig {
  name: string
  description: string
  tools: string[]
  systemPrompt: string
}

interface UsageStats {
  input: number
  output: number
  cost: number
  contextTokens: number
  turns: number
}

type ChildStatus = 'running' | 'completed' | 'failed' | 'aborted'

interface SingleResult {
  agent: string
  task: string
  status: ChildStatus
  exitCode: number | null
  messages: Message[]
  stderr: string
  usage: UsageStats
  model?: string
  stopReason?: string
  errorMessage?: string
  killError?: string
  step?: number
}

type Mode = 'single' | 'chain' | 'parallel'

interface SubagentDetails {
  mode: Mode
  results: SingleResult[]
  isError: boolean
}

type ToolResult = { content: { type: 'text'; text: string }[]; details: SubagentDetails; isError?: boolean }

/** Bundled agents only: never ~/.pi/agent/agents or the project's .pi/agents. */
export function loadAgents(dir = AGENTS_DIR): AgentConfig[] {
  const agents: AgentConfig[] = []
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const text = fs.readFileSync(path.join(dir, file), 'utf-8').replace(/\r\n/g, '\n')
    const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
    if (!m) continue
    const fields = Object.fromEntries(
      m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()])
    )
    if (!fields.name || !fields.description) continue
    const tools = (fields.tools ?? '').split(',').map((t) => t.trim()).filter(Boolean)
    agents.push({ name: fields.name, description: fields.description, tools, systemPrompt: m[2].trim() })
  }
  return agents
}

function getFinalOutput(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'assistant') continue
    for (const part of msg.content) if (part.type === 'text') return part.text
  }
  return ''
}

const isFailed = (r: SingleResult): boolean => r.status === 'failed' || r.status === 'aborted'

function failureText(r: SingleResult): string {
  const tail = r.stderr.trim().slice(-STDERR_TAIL)
  return [r.errorMessage, r.killError, tail && `stderr: ${tail}`, getFinalOutput(r.messages)].filter(Boolean).join('\n\n') || '(no output)'
}

/** Keeps the first maxLines lines / maxBytes bytes and says what was cut. */
export function capOutput(output: string, maxBytes = MAX_BYTES, maxLines = MAX_LINES): string {
  const totalBytes = Buffer.byteLength(output, 'utf8')
  const lines = output.split('\n')
  if (totalBytes <= maxBytes && lines.length <= maxLines) return output
  let kept = lines.slice(0, maxLines - 2).join('\n')
  const budget = maxBytes - 256
  while (Buffer.byteLength(kept, 'utf8') > budget) kept = kept.slice(0, Math.floor(kept.length * 0.9))
  const omitted = totalBytes - Buffer.byteLength(kept, 'utf8')
  return `${kept}\n\n[Output truncated: ${omitted} bytes omitted.]`
}

const cutText = (s: string): string => (s.length > MAX_ITEM_TEXT ? `${s.slice(0, MAX_ITEM_TEXT - 1)}…` : s)

/** A transcript item for details: texts cut to MAX_ITEM_TEXT, images replaced by a marker. */
function boundMessage(m: Message): Message {
  if (!('content' in m)) return m
  const content: unknown = m.content
  if (typeof content === 'string') return { ...m, content: cutText(content) } as Message
  if (!Array.isArray(content)) return m
  return { ...m, content: content.map(boundPart) } as Message
}

function boundPart(part: unknown): unknown {
  if (typeof part !== 'object' || part === null) return part
  const p = part as { type?: unknown; text?: unknown; thinking?: unknown; mimeType?: unknown }
  if (p.type === 'text' && typeof p.text === 'string') return { ...p, text: cutText(p.text) }
  if (p.type === 'thinking' && typeof p.thinking === 'string') return { ...p, thinking: cutText(p.thinking) }
  if (p.type === 'image') return { type: 'text', text: `[image ${String(p.mimeType)}]` }
  return part
}

/** A result for details: the child's last MAX_ITEMS transcript items, bounded, so updates stay small however long the child runs. */
export function boundResult(r: SingleResult): SingleResult {
  return { ...r, messages: r.messages.slice(-MAX_ITEMS).map(boundMessage) }
}

/** Keeps the last MAX_PREVIOUS characters of a chain step's output for {previous}. */
export function capPrevious(output: string): string {
  if (output.length <= MAX_PREVIOUS) return output
  return `[Earlier output cut: ${output.length - MAX_PREVIOUS} characters.]\n${output.slice(-MAX_PREVIOUS)}`
}

/** Pi's own CLI script, run by the same Node that runs this Pi (never pi.cmd, never a shell). */
function piCliScript(): string {
  const script = process.argv[1]
  if (!script || !fs.existsSync(script)) throw new Error(`Cannot find Pi's CLI script (process.argv[1] = ${script ?? 'undefined'}).`)
  return script
}

/**
 * Kills the child and its tree. A failed taskkill is reported through `onFail`, then the child itself is killed.
 * Resolves once taskkill has finished, so the report lands before the result is returned. macOS: opm-kill-tree.ts.
 */
function killTree(proc: ChildProcess, onFail: (message: string) => void): Promise<void> {
  if (proc.pid === undefined) return Promise.resolve()
  if (process.platform === 'darwin') {
    if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve() // its pid may be someone else's by now
    return killMacTree(proc.pid).then((why) => {
      if (!why) return
      onFail(`Could not stop the subagent's process tree (pid ${proc.pid}): ${why}. Its helpers may still be running.`)
      // A helper left alive may hold these open, and the run would wait for it.
      proc.stdout?.destroy()
      proc.stderr?.destroy()
    })
  }
  if (process.platform !== 'win32') {
    proc.kill('SIGTERM')
    setTimeout(() => proc.exitCode === null && proc.signalCode === null && proc.kill('SIGKILL'), KILL_GRACE_MS).unref()
    return Promise.resolve()
  }
  const pid = proc.pid
  return new Promise((done) => {
    const failed = (why: string): void => {
      onFail(`Could not stop the subagent's process tree (pid ${pid}): ${why}. Its helpers may still be running.`)
      proc.kill()
      done()
    }
    // The pid is a number we own, so the command line is constant.
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { shell: false, stdio: 'ignore', windowsHide: true })
      .on('error', (error) => failed(`taskkill failed to start (${error.message})`))
      // 128: no such process, so it had already exited.
      .on('exit', (code) => (code !== 0 && code !== 128 ? failed(`taskkill exited with code ${code}`) : done()))
  })
}

// ponytail: one child per Pi process; the GPU fits one model, so helpers queue behind each other.
let queueTail: Promise<unknown> = Promise.resolve()
// A parallel call queues as one job; its children skip the queue and start together.
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueTail.then(fn, fn)
  queueTail = run.catch(() => undefined)
  return run
}

interface Dispatch {
  cwd: string
  model?: string
  thinkingLevel?: string
}

function runAgent(
  dispatch: Dispatch,
  agent: AgentConfig,
  task: string,
  step: number | undefined,
  signal: AbortSignal | undefined,
  emit: (r: SingleResult) => void,
  queue: (fn: () => Promise<SingleResult>) => Promise<SingleResult> = oneAtATime
): Promise<SingleResult> {
  const result: SingleResult = {
    agent: agent.name,
    task,
    status: 'running',
    exitCode: null,
    messages: [],
    stderr: '',
    usage: { input: 0, output: 0, cost: 0, contextTokens: 0, turns: 0 },
    model: dispatch.model,
    step
  }
  return queue(async () => {
    if (signal?.aborted) {
      result.status = 'aborted'
      result.errorMessage = 'Subagent was aborted before starting'
      return result
    }
    // No discovered extensions and no project-local files (--no-approve), only the permission gate, read-only.
    const args = [piCliScript(), '--mode', 'json', '-p', '--no-session', '--no-extensions', '--no-approve', '--extension', PERMISSIONS_EXT]
    if (dispatch.model) args.push('--model', dispatch.model)
    if (dispatch.thinkingLevel) args.push('--thinking', dispatch.thinkingLevel)
    if (agent.tools.length > 0) args.push('--tools', agent.tools.join(','))
    if (agent.systemPrompt) args.push('--append-system-prompt', agent.systemPrompt)
    args.push(`Task: ${task}`)
    emit(result)

    let aborted = false
    let killing: Promise<void> | undefined
    const outcome = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      let buffer = ''
      const processLine = (line: string): void => {
        if (!line.trim()) return
        let event: JsonAgentSessionEvent
        try {
          event = JSON.parse(line) as JsonAgentSessionEvent
        } catch {
          return
        }
        if (event.type !== 'message_end') return
        const message = event.message
        if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'toolResult') return
        result.messages.push(message)
        if (message.role === 'assistant') {
          result.usage.turns++
          result.usage.input += message.usage.input
          result.usage.output += message.usage.output
          result.usage.cost += message.usage.cost.total
          result.usage.contextTokens = message.usage.totalTokens
          result.model ??= message.model
          result.stopReason = message.stopReason
          result.errorMessage = message.errorMessage
        }
        emit(result)
      }

      let proc: ChildProcess
      try {
        proc = spawn(process.execPath, args, {
          cwd: dispatch.cwd,
          env: { ...process.env, OPM_PERMISSION_LEVEL: 'read-only' },
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        })
      } catch (error) {
        resolve({ code: null, error: error instanceof Error ? error : new Error(String(error)) })
        return
      }
      const onAbort = (): void => {
        aborted = true
        killing = killTree(proc, (message) => (result.killError = message))
      }
      // Decode as a stream so a character split across chunks stays whole.
      proc.stdout?.setEncoding('utf8')
      proc.stderr?.setEncoding('utf8')
      proc.stdout?.on('data', (data: string) => {
        const lines = data.split('\n')
        lines[0] = buffer + lines[0]
        buffer = lines.pop() ?? ''
        for (const line of lines) processLine(line.replace(/\r$/, ''))
      })
      proc.stderr?.on('data', (data: string) => {
        result.stderr = (result.stderr + data).slice(-STDERR_TAIL * 4)
      })
      proc.on('error', (error) => {
        signal?.removeEventListener('abort', onAbort)
        resolve({ code: null, error })
      })
      proc.on('close', (code) => {
        if (buffer.trim()) processLine(buffer)
        signal?.removeEventListener('abort', onAbort)
        resolve({ code })
      })
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    })

    await killing
    result.exitCode = outcome.code
    if (aborted) {
      result.status = 'aborted'
      result.errorMessage ||= 'Subagent was aborted'
    } else if (outcome.error) {
      result.status = 'failed'
      result.errorMessage = `Failed to start subagent: ${outcome.error.message}`
    } else if (outcome.code !== 0) {
      result.status = 'failed'
      result.errorMessage ||= `Subagent exited with code ${outcome.code}`
    } else if (result.stopReason === 'aborted') result.status = 'aborted'
    else if (result.stopReason === 'error') result.status = 'failed'
    else result.status = 'completed'
    return result
  })
}

interface Step {
  agent: string
  task: string
}

/** Returns the steps to run, or an error message. */
function parseParams(params: unknown): { mode: Mode; steps: Step[] } | string {
  const p = (typeof params === 'object' && params !== null ? params : {}) as Record<string, unknown>
  const isStep = (s: unknown): s is Step =>
    typeof s === 'object' && s !== null && typeof (s as Step).agent === 'string' && typeof (s as Step).task === 'string'
  const hasSingle = typeof p.agent === 'string' && typeof p.task === 'string'
  const chain = Array.isArray(p.chain) ? p.chain : []
  const tasks = Array.isArray(p.tasks) ? p.tasks : []
  if ([hasSingle, chain.length > 0, tasks.length > 0].filter(Boolean).length !== 1) {
    return 'Invalid parameters. Provide exactly one mode: agent + task, chain, or tasks.'
  }
  if (hasSingle) return { mode: 'single', steps: [{ agent: p.agent as string, task: p.task as string }] }
  if (tasks.length > MAX_PARALLEL) return `Too many parallel tasks (${tasks.length}). The limit is ${MAX_PARALLEL}; split the work or send it in two calls.`
  if (tasks.length > 0) return tasks.every(isStep) ? { mode: 'parallel', steps: tasks } : 'Invalid parameters. Each parallel task needs agent and task.'
  if (!chain.every(isStep)) return 'Invalid parameters. Each chain step needs agent and task.'
  return { mode: 'chain', steps: chain }
}

const stepSchema = {
  type: 'object',
  properties: {
    agent: { type: 'string', description: 'Name of the agent to invoke' },
    task: { type: 'string', description: 'Task for the agent; in a chain, {previous} is replaced by the prior step\'s output' }
  },
  required: ['agent', 'task']
}

export const parameters = {
  type: 'object',
  properties: {
    agent: { type: 'string', description: 'Name of the agent to invoke (single mode)' },
    task: { type: 'string', description: 'Task to delegate (single mode)' },
    chain: { type: 'array', items: stepSchema, description: 'Steps run one after another (chain mode)' },
    tasks: {
      type: 'array',
      items: stepSchema,
      maxItems: MAX_PARALLEL,
      description: `Independent jobs run at the same time, at most ${MAX_PARALLEL} (parallel mode)`
    }
  }
}

export default function opmSubagents(pi: ExtensionAPI): void {
  const agents = loadAgents()
  const agentList = agents.map((a) => `${a.name}: ${a.description}`).join('; ')

  pi.registerTool({
    name: 'subagent',
    label: 'Subagent',
    description: [
      'Hand a search or research job to a read-only helper agent with its own clean context; it reads this folder and returns a short summary.',
      'Modes: single (agent + task), chain (steps run in order; {previous} in a task is replaced by the prior step\'s output),',
      `or parallel (tasks: up to ${MAX_PARALLEL} independent jobs at once, for example searching three areas of the code; the helpers share one model server, so they may take turns).`,
      `Agents: ${agentList}.`
    ].join(' '),
    parameters,

    async execute(_toolCallId, params, signal, onUpdate, ctx): Promise<ToolResult> {
      const parsed = parseParams(params)
      const fail = (text: string, mode: Mode = 'single', results: SingleResult[] = []): ToolResult => ({
        content: [{ type: 'text', text: capOutput(text) }],
        details: { mode, results, isError: true },
        isError: true
      })
      if (typeof parsed === 'string') return fail(`${parsed}\nAvailable agents: ${agents.map((a) => a.name).join(', ')}`)
      const { mode, steps } = parsed

      const resolved: AgentConfig[] = []
      for (const step of steps) {
        const agent = agents.find((a) => a.name === step.agent)
        if (!agent) {
          const available = agents.map((a) => `"${a.name}"`).join(', ')
          return fail(`Unknown agent: "${step.agent}". Available agents: ${available}.`, mode)
        }
        resolved.push(agent)
        if (step.task.length > MAX_TASK) {
          return fail(
            `The task for ${step.agent} is ${step.task.length} characters; the limit is ${MAX_TASK}. Shorten it and point the helper at files instead of pasting them.`,
            mode
          )
        }
      }

      const dispatch: Dispatch = {
        cwd: ctx.cwd,
        model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
        thinkingLevel: ctx.thinkingLevel
      }
      if (mode === 'parallel') return runParallel(dispatch, steps, resolved, signal, onUpdate)

      const results: SingleResult[] = []
      let previous = ''
      for (let i = 0; i < steps.length; i++) {
        const task = steps[i].task.replace(/\{previous\}/g, () => capPrevious(previous))
        // One {previous} fits the command line; several could pass Windows' 32K cap.
        if (task.length > MAX_TASK + MAX_PREVIOUS + 100) {
          return fail(`Chain step ${i + 1}'s task is ${task.length} characters once {previous} is filled in. Use {previous} once.`, mode, results)
        }
        const result = await runAgent(dispatch, resolved[i], task, mode === 'chain' ? i + 1 : undefined, signal, (current) =>
          onUpdate?.({
            content: [{ type: 'text', text: getFinalOutput(current.messages) || '(running...)' }],
            details: { mode, results: [...results, boundResult(current)], isError: false }
          })
        )
        results.push(boundResult(result))
        if (isFailed(result)) {
          const where = mode === 'chain' ? `Chain stopped at step ${i + 1} (${result.agent})` : `Agent ${result.status}`
          return fail(`${where}: ${failureText(result)}`, mode, results)
        }
        previous = getFinalOutput(result.messages)
      }
      return {
        content: [{ type: 'text', text: capOutput(previous || '(no output)') }],
        details: { mode, results, isError: false }
      }
    }
  })
}

type Update = ((partial: { content: { type: 'text'; text: string }[]; details: SubagentDetails }) => void) | undefined

/** One section per task, in order, each cut to an equal share of the output cap (4 lines per section kept for its heading and spacing). */
function parallelText(results: SingleResult[]): string {
  const n = results.length
  const sections = results.map((r, i) => {
    const body = r.status === 'running' ? getFinalOutput(r.messages) || '(running...)' : isFailed(r) ? failureText(r) : getFinalOutput(r.messages) || '(no output)'
    return `## ${r.agent} (${i + 1}/${n})\n\n${capOutput(body, Math.floor((MAX_BYTES - 512) / n), Math.floor((MAX_LINES - 10) / n) - 4)}`
  })
  const failed = results.filter(isFailed).length
  const finished = results.filter((r) => r.status === 'completed').length
  const head = `${finished} of ${n} helpers finished${failed ? `; ${failed} failed` : ''}.`
  return capOutput([head, ...sections].join('\n\n'))
}

/** Starts every child at once (the whole call queues as one job) and waits for all of them. */
function runParallel(dispatch: Dispatch, steps: Step[], agents: AgentConfig[], signal: AbortSignal | undefined, onUpdate: Update): Promise<ToolResult> {
  const live: SingleResult[] = []
  const update = (): void => {
    const results = live.map(boundResult)
    onUpdate?.({ content: [{ type: 'text', text: parallelText(live) }], details: { mode: 'parallel', results, isError: false } })
  }
  return oneAtATime(async () => {
    const done = await Promise.all(
      steps.map((s, i) =>
        runAgent(dispatch, agents[i], s.task, i + 1, signal, (r) => {
          live[i] = r
          if (live.filter(Boolean).length === steps.length) update()
        }, (fn) => fn())
      )
    )
    const results = done.map(boundResult)
    const isError = done.every(isFailed)
    return { content: [{ type: 'text', text: parallelText(done) }], details: { mode: 'parallel', results, isError }, ...(isError && { isError }) }
  })
}
