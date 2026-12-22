// opm-move: a `move_session` tool the model calls when the user asks it to work in another folder. Pi runs tools in
// the session's folder and can't change it mid-run, so the tool only asks the user (a confirm card) and returns
// details.moveTo; OPM Desktop moves the session once the run has settled. Contract in ARCHITECTURE.md.
import { statSync } from 'node:fs'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { isNetwork, isNetworkPath, resolveToolPath } from './opm-permissions'

export const DESCRIPTION =
  "Move this whole session (the conversation and every later tool call) to another folder, when the user asks you " +
  "to work in a folder other than the current one. The user confirms it. The move happens when your turn ends, so " +
  "after a successful call, end your turn: the user's next message runs in the new folder. Don't use `cd` for this."

type Result = { content: { type: 'text'; text: string }[]; details: { moveTo?: string } }
const reply = (text: string, moveTo?: string): Result => ({ content: [{ type: 'text', text }], details: moveTo ? { moveTo } : {} })

export async function moveSession(input: string, ctx: Pick<ExtensionContext, 'cwd' | 'hasUI' | 'ui'>): Promise<Result> {
  const to = resolveToolPath(input, ctx.cwd)
  const mac = process.platform === 'darwin'
  if (mac && isNetworkPath(to)) return reply(`Not moved: ${to} is a network path. A shared folder has to be mounted first; use its path under /Volumes.`)
  // Checked before anything touches it, links and junctions included: a stat of a share would send it the user's
  // Windows sign-in. On macOS Pi can run on a mounted share, so there the user is asked before the share is touched.
  const share = isNetwork(to)
  if (share && !mac) return reply(`Not moved: ${to} is a network or WSL folder, which OPM Desktop can't run Pi in.`)
  const isFolder = (): boolean => {
    try {
      return statSync(to).isDirectory()
    } catch {
      return false // missing: reported below
    }
  }
  const notFolder = `Not moved: ${to} is not an existing folder.`
  if (!share && !isFolder()) return reply(notFolder)
  if (to.toLowerCase() === ctx.cwd.toLowerCase()) return reply(`Not moved: this session already runs in ${to}.`)
  if (!ctx.hasUI) return reply('Not moved: there is no way to ask the user here.')
  const ok = await ctx.ui.confirm('Move this session?', `From ${ctx.cwd}\nTo ${to}\n\nThe conversation continues there once this turn ends.`)
  if (!ok) return reply('Not moved: the user declined. Keep working in the current folder.')
  if (share && !isFolder()) return reply(notFolder)
  return reply(`The session moves to ${to} when this turn ends. End your turn now; the next message runs there.`, to)
}

export default function opmMove(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'move_session',
    label: 'Move session',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'The folder to move to, absolute or relative to the current one.' } },
      required: ['path'],
      additionalProperties: false
    },
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return moveSession((params as { path: string }).path, ctx)
    }
  })
}
