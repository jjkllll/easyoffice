import { describe, expect, it } from 'vitest'
import { commentDropWarning } from '../src/comments'

describe('commentDropWarning', () => {
  it('is silent when comments survive', () => {
    const before = '// a\n// b\n{ id: "x" }'
    expect(commentDropWarning(before, '// a\n// b\n{ id: "x", version: 2 }')).toBeNull()
  })

  it('warns when a rewrite removes every comment', () => {
    expect(commentDropWarning('// a\n{ id: "x" }', '{ id: "x" }')).toContain('all 1')
  })

  it('warns when most comments disappear', () => {
    const before = '// 1\n// 2\n// 3\n// 4\n{ id: "x" }'
    expect(commentDropWarning(before, '// 1\n{ id: "x" }')).toContain('drop from 4 to 1')
  })

  it('stays silent when there was nothing to lose', () => {
    expect(commentDropWarning('{ id: "x" }', '{ id: "y" }')).toBeNull()
  })
})
