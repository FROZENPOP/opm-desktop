import { defineConfig } from '@playwright/test'

// Never put a window on the owner's screen: the packaged app the test launches inherits this.
process.env.OPM_HEADLESS = '1'

// The built app in dist/win-unpacked (npm run dist first). Not part of npm test or npm run test:e2e.
export default defineConfig({
  testDir: 'test/packaged',
  timeout: 60_000,
  workers: 1,
  reporter: 'list'
})
