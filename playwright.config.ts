import { defineConfig } from '@playwright/test'

// Never put a window on the owner's screen: every app the tests launch inherits this.
process.env.OPM_HEADLESS = '1'

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  workers: 1,
  reporter: 'list'
})
