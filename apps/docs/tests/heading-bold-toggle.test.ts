import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { buildBlankDocx, parseDocx, saveDocx, type StyleInfo } from '@easyoffice/docx-engine'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { formatSelectionActive, toggleFormatMark } from '../src/renderer/editor/format-toggle'
import { pmDocToSavePlan, type PmNode } from '../src/renderer/editor/convert'

const editors: Editor[] = []
afterEach(() => {
  for (const e of editors.splice(0)) e.destroy()
})

const track = (editor: Editor): Editor => {
  editors.push(editor)
  return editor
}

const heading1: StyleInfo = {
  styleId: 'Heading1',
  name: 'heading 1',
  type: 'paragraph',
  headingLevel: 1,
  display: { bold: true },
}
const heading2: StyleInfo = {
  styleId: 'Heading2',
  name: 'heading 2',
  type: 'paragraph',
  headingLevel: 2,
  display: { bold: true },
}
const title: StyleInfo = {
  styleId: 'Title',
  name: 'Title',
  type: 'paragraph',
  display: { bold: true, sizeHalfPoints: 56 },
}
const normal: StyleInfo = {
  styleId: 'Normal',
  name: 'Normal',
  type: 'paragraph',
  isDefault: true,
}

const styleMap = new Map<string, StyleInfo>([
  ['Normal', normal],
  ['Heading1', heading1],
  ['Heading2', heading2],
  ['Title', title],
])

const makeEditor = (content: unknown[]) => {
  const editor = track(
    new Editor({
      element: document.createElement('div'),
      extensions: editorExtensions,
      content: { type: 'doc', content } as never,
    }),
  )
  editor.storage.listNumbering.styles = styleMap
  return editor
}

const marksOf = (editor: Editor, blockIndex = 0) =>
  editor.state.doc.child(blockIndex).firstChild!.marks
const styleAttrs = (editor: Editor, blockIndex = 0) =>
  marksOf(editor, blockIndex).find((m) => m.type.name === 'docTextStyle')?.attrs

describe('style-inherited bold toggle (headings / title styles)', () => {
  it('turns a bold heading style off and back on, writing and retiring boldOff', () => {
    const editor = makeEditor([
      {
        type: 'docHeading',
        attrs: { level: 1, styleId: 'Heading1' },
        content: [{ type: 'text', text: 'Heading' }],
      },
    ])
    editor.commands.setTextSelection({ from: 1, to: 8 })
    expect(formatSelectionActive(editor, 'bold')).toBe(true)

    toggleFormatMark(editor, 'bold')
    expect(formatSelectionActive(editor, 'bold')).toBe(false)
    expect(marksOf(editor).some((m) => m.type.name === 'bold')).toBe(false)
    expect(styleAttrs(editor)?.boldOff).toBe(true)
    expect((editor.view.dom.querySelector('h1 span') as HTMLElement)?.style.fontWeight).toBe(
      'normal',
    )

    toggleFormatMark(editor, 'bold')
    expect(formatSelectionActive(editor, 'bold')).toBe(true)
    expect(marksOf(editor).some((m) => m.type.name === 'bold')).toBe(true)
    expect(styleAttrs(editor)?.boldOff).toBe(false)
    expect(editor.view.dom.querySelector('h1 strong')).not.toBeNull()
  })

  it('works for heading 2 and a Title paragraph style from a template', () => {
    const editor = makeEditor([
      {
        type: 'docHeading',
        attrs: { level: 2, styleId: 'Heading2' },
        content: [{ type: 'text', text: 'Small' }],
      },
      {
        type: 'docParagraph',
        attrs: { styleId: 'Title' },
        content: [{ type: 'text', text: 'Big' }],
      },
    ])

    editor.commands.setTextSelection({ from: 1, to: 6 })
    toggleFormatMark(editor, 'bold')
    expect(styleAttrs(editor, 0)?.boldOff).toBe(true)
    expect(formatSelectionActive(editor, 'bold')).toBe(false)

    editor.commands.setTextSelection({ from: 8, to: 11 })
    toggleFormatMark(editor, 'bold')
    expect(styleAttrs(editor, 1)?.boldOff).toBe(true)
    expect(formatSelectionActive(editor, 'bold')).toBe(false)

    toggleFormatMark(editor, 'bold')
    expect(marksOf(editor, 1).some((m) => m.type.name === 'bold')).toBe(true)
    expect(styleAttrs(editor, 1)?.boldOff).toBe(false)
  })

  it('keeps direct bold working on body text without adding an off-switch', () => {
    const editor = makeEditor([{ type: 'docParagraph', content: [{ type: 'text', text: 'Body' }] }])
    editor.commands.setTextSelection({ from: 1, to: 5 })
    expect(formatSelectionActive(editor, 'bold')).toBe(false)

    toggleFormatMark(editor, 'bold')
    expect(marksOf(editor).some((m) => m.type.name === 'bold')).toBe(true)
    expect(styleAttrs(editor)?.boldOff ?? null).not.toBe(true)
    expect(formatSelectionActive(editor, 'bold')).toBe(true)

    toggleFormatMark(editor, 'bold')
    expect(marksOf(editor).some((m) => m.type.name === 'bold')).toBe(false)
    expect(formatSelectionActive(editor, 'bold')).toBe(false)
  })

  it('un-bolding at a caret in a heading types normal text', () => {
    const editor = makeEditor([
      {
        type: 'docHeading',
        attrs: { level: 1, styleId: 'Heading1' },
        content: [{ type: 'text', text: 'Head' }],
      },
    ])
    editor.commands.setTextSelection(5)
    toggleFormatMark(editor, 'bold')
    editor.view.dispatch(editor.state.tr.insertText('ing'))
    const typed = editor.state.doc.child(0).lastChild!
    expect(typed.text).toContain('ing')
    expect(typed.marks.some((m) => m.type.name === 'bold')).toBe(false)
    expect(typed.marks.find((m) => m.type.name === 'docTextStyle')?.attrs.boldOff).toBe(true)
  })

  it('saves the off-switch as explicit w:b=false so a reopened heading stays regular', async () => {
    const parsed = await parseDocx(await buildBlankDocx())
    const editor = track(
      new Editor({
        element: document.createElement('div'),
        extensions: editorExtensions,
        content: {
          type: 'doc',
          content: [
            {
              type: 'docHeading',
              attrs: { level: 1, styleId: 'Heading1' },
              content: [{ type: 'text', text: 'Heading' }],
            },
          ],
        } as never,
      }),
    )
    editor.storage.listNumbering.styles = parsed.styles
    editor.storage.listNumbering.docDefaults = parsed.docDefaults
    editor.commands.setTextSelection({ from: 1, to: 8 })
    toggleFormatMark(editor, 'bold')
    const saved = await saveDocx(
      parsed,
      pmDocToSavePlan(editor.getJSON() as PmNode, parsed.blocks).saveBlocks,
    )
    const reparsed = await parseDocx(saved)
    const heading = reparsed.blocks.find((b) => b.type === 'heading')!
    expect(heading.runs?.map((r) => r.text).join('')).toBe('Heading')
    expect(heading.runs?.[0]?.bold).toBe(false)
    expect(heading.runs?.[0]?.effective?.bold ?? false).toBe(false)
  })
})
