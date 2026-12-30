import { describe, expect, it } from 'vitest'
import { SCRIPT_PARAMETERS } from '../src/renderer/ai/script-worker'

describe('script worker parameters', () => {
  it('constructs a strict-mode async function without reserved parameter names', () => {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
    expect(SCRIPT_PARAMETERS).not.toContain('eval')
    expect(() => new AsyncFunction(...SCRIPT_PARAMETERS, '"use strict";' + String.fromCharCode(10) + 'return tables')).not.toThrow()
    expect(SCRIPT_PARAMETERS).toContain('tables')
  })
})