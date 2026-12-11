import { describe, expect, it } from 'vitest'
import { confirmNeed } from '../src/confirm'
import type { MacroDoc } from '../src/types'

const base: MacroDoc = {
  id: 'docs.x',
  app: 'docs',
  name: 'x',
  version: 1,
  scope: 'document',
  steps: [{ kind: 'docOps', ops: [{ op: 'setFont' }] }],
}

describe('confirmNeed', () => {
  it('asks nothing for a plain macro', () => {
    expect(confirmNeed(base, false)).toBe('none')
  })

  it('asks once for a write macro and then remembers', () => {
    const write: MacroDoc = { ...base, requiresConfirm: ['write'] }
    expect(confirmNeed(write, false)).toBe('first-run')
    expect(confirmNeed(write, true)).toBe('none')
  })

  it('asks every time for a destructive macro', () => {
    const destructive: MacroDoc = { ...base, requiresConfirm: ['destructive'] }
    expect(confirmNeed(destructive, false)).toBe('always')
    expect(confirmNeed(destructive, true)).toBe('always')
  })

  it('asks once for a model-authored macro the user has not run', () => {
    expect(confirmNeed({ ...base, origin: 'model' }, false)).toBe('first-run')
    expect(confirmNeed({ ...base, origin: 'model' }, true)).toBe('none')
  })
})
