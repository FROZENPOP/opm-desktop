import { describe, expect, it } from 'vitest'
import { createCrashPolicy } from './crash'

describe('createCrashPolicy', () => {
  it('reloads twice, then the third crash within a minute asks instead', () => {
    let t = 0
    const p = createCrashPolicy(() => t)
    expect(p.onCrash()).toBe('reload')
    t = 20_000
    expect(p.onCrash()).toBe('reload')
    t = 59_999
    expect(p.onCrash()).toBe('ask')
  })
  it('crashes more than a minute apart keep reloading', () => {
    let t = 0
    const p = createCrashPolicy(() => t)
    for (let i = 0; i < 10; i++) {
      expect(p.onCrash()).toBe('reload')
      t += 31_000
    }
  })
  it('after asking (Try again), the count starts over', () => {
    const p = createCrashPolicy(() => 0)
    p.onCrash()
    p.onCrash()
    expect(p.onCrash()).toBe('ask')
    expect(p.onCrash()).toBe('reload')
  })
})
