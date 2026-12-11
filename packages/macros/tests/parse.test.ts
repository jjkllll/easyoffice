import { describe, expect, it } from 'vitest'
import { countCommentLines, parseMacro } from '../src/parse'

describe('parseMacro', () => {
  it('accepts comments and trailing commas', () => {
    const text = `{
      // a comment
      id: "docs.x",
      name: "x",
      version: 1,
    }`
    const out = parseMacro(text)
    expect(out.ok).toBe(true)
    if (out.ok) expect(out.parsed.macro.id).toBe('docs.x')
  })

  it('reports the line of a syntax error', () => {
    const out = parseMacro('{\n  id: "a"\n  name: "b"\n}')
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.line).toBeGreaterThan(0)
  })

  it('refuses a non-object document', () => {
    const out = parseMacro('[]')
    expect(out.ok).toBe(false)
  })
})

describe('countCommentLines', () => {
  it('counts comment-only lines and ignores "//" inside strings', () => {
    const text = ['// one', 'const a = "http://x"', '  // two', '{ id: "y" }'].join('\n')
    expect(countCommentLines(text)).toBe(2)
  })

  it('counts a block comment line once', () => {
    expect(countCommentLines('/* why */\n{ }')).toBe(1)
  })
})
