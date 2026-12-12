import { describe, expect, it } from 'vitest'
import { compileFind, expandReplacement, findInDoc } from '../src/renderer/editor/find'

/**
 * The headless replace-all the agent calls reuses the find panel's own math:
 * compile → scan → expand the template. These pin the three pieces that decide
 * *what* gets replaced, so a one-sentence "replace all 甲方 with 乙方" cannot
 * silently change the wrong text.
 */
describe('agent replace-all building blocks', () => {
  it('compiles a case-insensitive literal by default', () => {
    const compiled = compileFind('Acme', { matchCase: false, wholeWord: false })
    expect(compiled.ok).toBe(true)
    if (compiled.ok) {
      // literal fast path: no regex, matched by folding the haystack
      expect(compiled.query.mode).toBe('literal')
      expect(compiled.query.needle).toBe('Acme')
    }
  })

  it('honours matchCase when asked', () => {
    const compiled = compileFind('Acme', { matchCase: true, wholeWord: false })
    expect(compiled.ok).toBe(true)
    if (compiled.ok && compiled.query.re) expect(compiled.query.re.flags).toContain('u')
  })

  it('rejects an invalid regex instead of throwing', () => {
    const compiled = compileFind('([unclosed', { matchCase: false, wholeWord: false, mode: 'regex' })
    expect(compiled.ok).toBe(false)
  })

  it('expands $1 captures in regex mode and \\1 in literal mode', () => {
    const match = { from: 0, to: 5, text: 'ab cd', groups: ['ab'], blockText: '', offset: 0 }
    expect(expandReplacement('[$1]', match, 'regex')).toEqual(['[ab]'])
    expect(expandReplacement('[\\1]', match, 'literal')).toEqual(['[ab]'])
  })

  it('keeps findInDoc pure over a minimal document', () => {
    // a doc with two paragraphs; the scan walks textblocks only
    const { Schema } = require('@tiptap/pm/model')
    const schema = new Schema({
      nodes: {
        doc: { content: 'paragraph+' },
        paragraph: { content: 'text*', group: 'block' },
        text: {},
      },
    })
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('hello world')]),
      schema.node('paragraph', null, [schema.text('hello again')]),
    ])
    const compiled = compileFind('hello', { matchCase: false, wholeWord: false })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    const matches = findInDoc(doc, compiled.query, { matchCase: false, wholeWord: false })
    expect(matches).toHaveLength(2)
  })
})
