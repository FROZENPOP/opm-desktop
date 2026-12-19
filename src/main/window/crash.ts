export const CRASH_WINDOW_MS = 60_000
export const CRASH_LIMIT = 3

/**
 * What to do when the page's process dies: reload it, or, on the third crash within a minute, stop and ask.
 * Asking resets the count, so Try again gets another three.
 */
export function createCrashPolicy(now: () => number = Date.now): { onCrash(): 'reload' | 'ask' } {
  let times: number[] = []
  return {
    onCrash() {
      const t = now()
      times = [...times.filter((x) => t - x < CRASH_WINDOW_MS), t]
      if (times.length < CRASH_LIMIT) return 'reload'
      times = []
      return 'ask'
    }
  }
}
