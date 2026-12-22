import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// Never put a window on the owner's screen: the packaged app the test launches inherits this.
process.env.OPM_HEADLESS = '1'
// Never read or write the owner's real ~/.pi/agent.
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), 'opm-packaged-agent-'))

// The app npm run dist built for this system: dist/win-unpacked or dist/mac-arm64, and the .dmg (npm run dist first). Not part of npm test or npm run test:e2e.
export default defineConfig({
  testDir: 'test/packaged',
  timeout: 60_000,
  workers: 1,
  reporter: 'list'
})
