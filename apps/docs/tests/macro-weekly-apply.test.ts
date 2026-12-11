import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { BUILTIN_MACROS, parseMacro, validateMacro } from '../../../packages/macros/src'
import { docsMacroCatalog, runDocsMacro } from '../src/renderer/macros/host'

/** The shipped weekly-report macro must parse, validate against docs ops, and apply. */

const editors = new Set<Editor>()

afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors.clear()
})

function doc(): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: [
        {
          type: 'docHeading',
          attrs: { docxIndex: null, level: 1 },
          content: [{ type: 'text', text: '周报' }],
        },
        {
          type: 'docParagraph',
          attrs: { docxIndex: null },
          content: [{ type: 'text', text: '正文内容' }],
        },
      ],
    },
  })
  editors.add(editor)
  return editor
}

describe('weekly-format builtin macro', () => {
  it('parses, validates and applies through the docs capability', async () => {
    const template = BUILTIN_MACROS[0]!
    const parsed = parseMacro(template.text, template.file)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.parsed.commentLines).toBeGreaterThan(0)
    expect(
      validateMacro(parsed.parsed.macro, { app: 'docs', catalog: docsMacroCatalog() }),
    ).toEqual([])

    const editor = doc()
    const dry = await runDocsMacro(editor, parsed.parsed.macro, { dryRun: true })
    expect(dry.ok).toBe(true)
    expect(dry.changed).toBe(0)

    const report = await runDocsMacro(editor, parsed.parsed.macro)
    expect(report.ok).toBe(true)
    expect(report.changed).toBeGreaterThan(0)

    const json = JSON.stringify(editor.getJSON())
    // the heading kept its own font; the body paragraph got the body font
    expect(json).toContain('黑体')
    expect(json).toContain('宋体')
    expect(json).toContain('"indentFirstLine":480')
  })
})
