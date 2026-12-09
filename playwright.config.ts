import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// Never put a window on the owner's screen: every app the tests launch inherits this.
process.env.OPM_HEADLESS = '1'
// Never read or write the owner's real ~/.pi/agent: every app the tests launch gets an empty agent folder unless a
// spec passes its own.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'opm-e2e-agent-'))

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list'
})
