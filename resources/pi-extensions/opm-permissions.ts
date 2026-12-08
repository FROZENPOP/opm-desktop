// Permission levels for OPM Desktop: a gate on Pi's tool calls that asks through extension UI dialogs.
// A gate, not a sandbox. Contract: ARCHITECTURE.md, "Bundled Pi extensions". Imports only types and Node built-ins.
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolCallEventResult } from '@earendil-works/pi-coding-agent'

export const LEVELS = ['read-only', 'ask', 'auto-edit', 'full'] as const
export type Level = (typeof LEVELS)[number]

// subagent counts as a read tool: its helpers only get read-only tools.
const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'subagent'])
const EDIT_TOOLS = new Set(['edit', 'write'])
// Bundled opm-web tools: ask at every level but full, read-only included.
const WEB_TOOLS = new Set(['web_search', 'web_fetch'])

export const ALLOW_ONCE = 'Allow once'
export const DENY = 'Deny'
export const allowForSession = (tool: string): string => `Allow ${tool} for this session`

/** The path the way Pi's tools resolve it (leading @, Git Bash drive paths, ~, file:// URLs), then absolute. */
export function resolveToolPath(input: string, cwd: string): string {
  let p = input.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
  if (p.startsWith('@')) p = p.slice(1)
  if (process.platform === 'win32' && p.startsWith('/') && !p.startsWith('//') && !p.includes('\\')) {
    const m = p.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i)
    if (m) p = `${m[1].toUpperCase()}:\\${m[2]?.replaceAll('/', '\\') ?? ''}`
  }
  if (p === '~') p = homedir()
  else if (p.startsWith('~/') || (process.platform === 'win32' && p.startsWith('~\\'))) p = join(homedir(), p.slice(2))
  else if (/^file:\/\//.test(p)) p = fileURLToPath(p)
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p)
}

/** Real path of the nearest existing ancestor plus the rest, so a new file under a junction resolves through it. */
function realish(p: string): string {
  try {
    return realpathSync.native(p)
  } catch {
    const parent = dirname(p)
    return parent === p ? p : join(realish(parent), basename(p))
  }
}

/** A `.git` segment in any case. Windows also opens `.git.`, `.git ` and `.git::$INDEX_ALLOCATION` as `.git`. */
function isGitName(segment: string): boolean {
  const s = process.platform === 'win32' ? segment.split(':')[0].replace(/[. ]+$/, '') : segment
  return s.toLowerCase() === '.git'
}

/** True when the real path of `path` (already absolute) has a `.git` segment: git config and hooks there can run commands later. */
function isGitPath(path: string): boolean {
  return realish(path).split(/[\\/]/).some(isGitName)
}

/** True when `path` (already absolute) is the real cwd or inside it, compared on real paths. A `.git` path counts as outside. */
export function isInside(cwd: string, path: string): boolean {
  if (isGitPath(path)) return false
  const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s)
  const rel = relative(fold(realish(resolve(cwd))), fold(realish(path)))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

type Decision = 'run' | 'ask' | 'block'

export function decide(level: Level, tool: string, path: string | undefined, cwd: string): Decision {
  if (READ_TOOLS.has(tool) || level === 'full') return 'run'
  if (WEB_TOOLS.has(tool)) return 'ask'
  if (level === 'read-only') return 'block'
  if (level === 'auto-edit' && EDIT_TOOLS.has(tool) && path !== undefined && isInside(cwd, path)) return 'run'
  return 'ask'
}

/** One line for the approval title: the path for edit/write, else the command, url or query, at most 200 chars. */
function summary(input: Record<string, unknown>, path: string | undefined): string {
  if (path !== undefined) return path
  const first = [input.command, input.url, input.query].find((v) => typeof v === 'string')
  const text = typeof first === 'string' ? first : (JSON.stringify(input) ?? '')
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

export default function opmPermissions(pi: ExtensionAPI): void {
  let level: Level = 'ask'
  const allowed = new Set<string>() // "Allow <tool> for this session": until this Pi process ends

  pi.registerCommand('opm-permissions', {
    description: `Set the permission level: ${LEVELS.join(', ')}`,
    handler: async (args, ctx) => {
      const next = args.trim()
      if ((LEVELS as readonly string[]).includes(next)) level = next as Level
      else ctx.ui.notify(`Unknown permission level "${next}". Use one of: ${LEVELS.join(', ')}.`, 'error')
    }
  })

  pi.on('tool_call', async (event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> => {
    const tool = event.toolName
    const input: Record<string, unknown> = event.input
    const raw = EDIT_TOOLS.has(tool) ? input.path : undefined
    const path = typeof raw === 'string' ? resolveToolPath(raw, ctx.cwd) : undefined
    const decision = decide(level, tool, path, ctx.cwd)
    if (decision === 'run') return undefined
    if (decision === 'block') {
      return { block: true, reason: `The ${tool} call was blocked: the permission level is read-only.` }
    }
    // "Allow <tool> for this session" never covers .git paths: those ask every time.
    if (allowed.has(tool) && !(path !== undefined && isGitPath(path))) return undefined
    const forSession = allowForSession(tool)
    const choice = await ctx.ui.select(`Allow ${tool}: ${summary(input, path)}`, [ALLOW_ONCE, forSession, DENY])
    if (choice === ALLOW_ONCE) return undefined
    if (choice === forSession) {
      allowed.add(tool)
      return undefined
    }
    return { block: true, reason: `The user denied this ${tool} call.` }
  })
}
