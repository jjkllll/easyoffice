import { describe, expect, it } from 'vitest'
import { runSandboxedJs } from '../src/main/js-sandbox'

describe('sandboxed JS compute', () => {
  it('returns JSON results and exposes no host globals', () => {
    const sum = runSandboxedJs('return input.values.reduce((a, b) => a + b, 0)', { values: [1, 2, 3] })
    expect(sum.ok).toBe(true)
    expect(sum.output).toBe('6')
    const missing = runSandboxedJs('return typeof require + ":" + typeof process + ":" + typeof fetch', {})
    expect(missing.ok).toBe(true)
    expect(missing.output).toContain('undefined:undefined:undefined')
    const err = runSandboxedJs('throw new Error("boom")', {})
    expect(err.ok).toBe(false)
    expect(err.error).toContain('boom')
    expect(runSandboxedJs('', {}).ok).toBe(false)
  })

  it('stops an infinite loop with the timeout', () => {
    const start = Date.now()
    const loop = runSandboxedJs('while (true) {}', {}, 200)
    expect(loop.ok).toBe(false)
    expect(Date.now() - start).toBeLessThan(2000)
  })
})