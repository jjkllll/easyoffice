import { describe, expect, it } from 'vitest'
import { resolveProvider, type ProviderChoice } from '../src'

const choose = (over: Partial<ProviderChoice>): string | null =>
  resolveProvider({ saved: 'easyoffice', priority: 'local-first', ready: true, ...over })

describe('resolveProvider', () => {
  it('never picks local under cloud-only or cloud-first', () => {
    expect(choose({ priority: 'cloud-only' })).toBeNull()
    expect(choose({ priority: 'cloud-first' })).toBeNull()
  })

  it('takes over only the unconfigured default under local-first', () => {
    expect(choose({ saved: 'easyoffice' })).toBe('custom')
    // an explicit BYOK choice survives an upgrade
    expect(choose({ saved: 'claude' })).toBeNull()
    expect(choose({ saved: 'openai' })).toBeNull()
  })

  it('stays on the saved provider when nothing is ready', () => {
    expect(choose({ ready: false })).toBeNull()
    expect(choose({ priority: 'local-only', ready: false })).toBeNull()
  })

  it('forces local when it is ready and the user asked for local-only', () => {
    expect(choose({ priority: 'local-only', saved: 'claude' })).toBe('custom')
  })
})
