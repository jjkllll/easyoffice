import { describe, expect, it } from 'vitest'

import { decideRecovery, recoveryCopyDiskNewer, recoveryFileName } from '../src/recovery-copy'

describe('recoveryCopyDiskNewer', () => {
  it('is false when the recovery copy postdates the original (plain crash)', () => {
    expect(recoveryCopyDiskNewer(2_000, 1_000)).toBe(false)
  })

  it('is true when the original was modified after the copy was written', () => {
    expect(recoveryCopyDiskNewer(1_000, 2_000)).toBe(true)
  })

  it('treats equal timestamps as disk-newer so the user still sees the warning', () => {
    expect(recoveryCopyDiskNewer(1_000, 1_000)).toBe(true)
  })
})
describe('decideRecovery — whether an opening document offers its crash copy', () => {
  it('offers a copy whose text differs from the file on disk', () => {
    expect(decideRecovery('on disk', 'edited but never saved')).toBe('keep')
  })

  it('drops a copy that says exactly what the file says', () => {
    expect(decideRecovery('same', 'same')).toBe('drop')
  })

  it('drops when there is no copy at all', () => {
    expect(decideRecovery('on disk', null)).toBe('drop')
    expect(decideRecovery('on disk', undefined)).toBe('drop')
  })

  it('keeps an empty copy distinct from a non-empty file (a deleted-everything edit)', () => {
    expect(decideRecovery('original text', '')).toBe('keep')
  })
})

describe('recoveryFileName', () => {
  it('hashes the path to a short name and appends the document extension', () => {
    const name = recoveryFileName((input) => `hash-${input.length}-0123456789abcdef`, '/a/b.md', 'md')
    expect(name).toBe('hash-7-012345678.md')
  })
})
