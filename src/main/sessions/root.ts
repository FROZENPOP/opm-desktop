import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Pi's sessions directory: PI_CODING_AGENT_SESSION_DIR, else <PI_CODING_AGENT_DIR or ~/.pi/agent>/sessions. */
export function sessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_CODING_AGENT_SESSION_DIR) return resolve(env.PI_CODING_AGENT_SESSION_DIR)
  return join(env.PI_CODING_AGENT_DIR ? resolve(env.PI_CODING_AGENT_DIR) : join(homedir(), '.pi', 'agent'), 'sessions')
}
