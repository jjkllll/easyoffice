import { Editor } from '@tiptap/core'
import { parseDocx } from '@easyoffice/docx-engine'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDocx } from '../../../packages/docx-engine/tests/helpers/build-docx'
import { executeOps } from '../src/renderer/ai/ops'
import { blocksToPmDoc } from '../src/renderer/editor/convert'
import { editorExtensions } from '../src/renderer/editor/extensions'
import {
  setTableLookOption,
  setTableStyle as setTableStyleCommand,
} from '../src/renderer/editor/table-properties'
import {
  formatSelectionActive,
  tableCellFormatAt,
  toggleFormatMark,
} from '../src/renderer/editor/format-toggle'

;(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s }

const STYLE =
  '<w:style w:type="table" w:styleId="HeadBold"><w:name w:val="Head Bold"/>' +
  '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:i/><w:color w:val="FFFFFF"/></w:rPr>' +
  '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/></w:tcPr>' +
  '</w:tblStylePr>' +
  '</w:style>'

const TABLE =
  '<w:tbl><w:tblPr><w:tblStyle w:val="HeadBold"/><w:tblLook w:firstRow="1"/></w:tblPr>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:tc></w:tr>' +
  '<w:tr><w:tc><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:tc></w:tr>' +
  '</w:tbl>'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

async function openTable(): Promise<Editor> {
  const parsed = await parseDocx(await buildDocx({ bodyXml: TABLE, extraStylesXml: STYLE }))
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: blocksToPmDoc(parsed.blocks) as never,
  })
  editor.storage.listNumbering.styles = parsed.styles
  editors.push(editor)
  return editor
}

function textRange(editor: Editor, text: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null
  editor.state.doc.descendants((node, pos) => {
    if (!found && node.isText && node.text === text) found = { from: pos, to: pos + node.nodeSize }
  })
  if (!found) throw new Error(`text not found: ${text}`)
  return found
}

function textStyleAt(editor: Editor, text: string): Record<string, unknown> | null {
  let attrs: Record<string, unknown> | null = null
  editor.state.doc.descendants((node) => {
    if (node.isText && node.text === text) {
      const mark = node.marks.find((m) => m.type.name === 'docTextStyle')
      attrs = mark ? { ...mark.attrs } : null
    }
  })
  return attrs
}

describe('table style run formatting', () => {
  it('reports style-derived header bold/italic and lets a text toggle cancel them', async () => {
    const editor = await openTable()
    const table = editor.state.doc.child(0)
    const header = table.child(0).child(0)
    expect(header.attrs.bold).toBe(true)
    expect(header.attrs.italic).toBe(true)
    const headerCell = editor.view.dom.querySelector('th, td') as HTMLElement
    expect(headerCell.style.fontWeight).toBe('600')
    expect(headerCell.style.fontStyle).toBe('italic')
    editor.commands.setTextSelection(textRange(editor, 'Header'))
    expect(tableCellFormatAt(editor.state.doc, textRange(editor, 'Header').from)).toEqual({
      bold: true,
      italic: true,
    })
    expect(formatSelectionActive(editor, 'bold')).toBe(true)
    expect(formatSelectionActive(editor, 'italic')).toBe(true)
    toggleFormatMark(editor, 'bold')
    toggleFormatMark(editor, 'italic')
    expect(formatSelectionActive(editor, 'bold')).toBe(false)
    expect(formatSelectionActive(editor, 'italic')).toBe(false)
    expect(textStyleAt(editor, 'Header')).toMatchObject({ boldOff: true, italicOff: true })
    const span = headerCell.querySelector('span') as HTMLElement
    expect(span.style.fontWeight).toBe('normal')
    expect(span.style.fontStyle).toBe('normal')
    editor.commands.setTextSelection(textRange(editor, 'Header'))
    toggleFormatMark(editor, 'bold')
    expect(formatSelectionActive(editor, 'bold')).toBe(true)
    expect(textStyleAt(editor, 'Header')?.boldOff).toBe(false)
  })

  it('LLM setFont reaches table cells and cancels style-derived header bold/italic', async () => {
    const editor = await openTable()
    const outcome = executeOps(editor, [
      { op: 'setFont', target: { nodeType: 'table' }, color: 'FF0000', bold: false, italic: false },
    ])
    expect(outcome.ok).toBe(true)
    expect(outcome.results[0]).toMatchObject({ matched: 1, changed: 1 })
    expect(textStyleAt(editor, 'Header')).toMatchObject({
      color: 'FF0000',
      boldOff: true,
      italicOff: true,
    })
    expect(textStyleAt(editor, 'Body')).toMatchObject({ color: 'FF0000' })
    editor.commands.setTextSelection(textRange(editor, 'Header'))
    expect(formatSelectionActive(editor, 'bold')).toBe(false)
    expect(formatSelectionActive(editor, 'italic')).toBe(false)
  })

  it('LLM setFont with a selection inside a cell only styles the selected characters', async () => {
    const editor = await openTable()
    const range = textRange(editor, 'Header')
    editor.commands.setTextSelection({ from: range.from + 1, to: range.from + 4 })
    const outcome = executeOps(editor, [
      { op: 'setFont', target: { scope: 'selection' }, color: '00AA00' },
    ])
    expect(outcome.ok).toBe(true)
    expect(outcome.results[0]).toMatchObject({ matched: 1, changed: 1 })
    const colored: string[] = []
    editor.state.doc.descendants((node) => {
      if (!node.isText) return
      const mark = node.marks.find((m) => m.type.name === 'docTextStyle')
      if (mark?.attrs.color === '00AA00') colored.push(node.text ?? '')
    })
    expect(colored.join('')).toBe('ead')
  })

  it('LLM setFont with a caret inside a cell formats the whole cell paragraph', async () => {
    const editor = await openTable()
    const range = textRange(editor, 'Body')
    editor.commands.setTextSelection(range.from + 2)
    const outcome = executeOps(editor, [
      { op: 'setFont', target: { scope: 'selection' }, color: '0000FF' },
    ])
    expect(outcome.ok).toBe(true)
    expect(textStyleAt(editor, 'Body')).toMatchObject({ color: '0000FF' })
  })

  it('table style removal clears the stale style-derived header run formatting', async () => {
    const editor = await openTable()
    const styles = editor.storage.listNumbering.styles
    const headerCell = () => editor.state.doc.child(0).child(0).child(0)
    expect(headerCell().attrs).toMatchObject({
      bold: true,
      italic: true,
      color: 'FFFFFF',
      fill: '4472C4',
    })
    setTableStyleCommand(null, styles)(editor.state, editor.view.dispatch)
    expect(headerCell().attrs).toMatchObject({
      bold: false,
      italic: false,
      color: null,
      fill: null,
    })
    const td = editor.view.dom.querySelector('th, td') as HTMLElement
    expect(td.style.fontWeight).toBe('')
    expect(td.style.fontStyle).toBe('')
    expect(td.style.background).toBe('')
    editor.commands.setTextSelection(textRange(editor, 'Header'))
    expect(formatSelectionActive(editor, 'bold')).toBe(false)
  })

  it('toggling a table look option updates the derived cell formatting', async () => {
    const editor = await openTable()
    const styles = editor.storage.listNumbering.styles
    const headerCell = () => editor.state.doc.child(0).child(0).child(0)
    setTableLookOption('firstRow', false, styles)(editor.state, editor.view.dispatch)
    expect(headerCell().attrs).toMatchObject({
      bold: false,
      italic: false,
      color: null,
      fill: null,
    })
    setTableLookOption('firstRow', true, styles)(editor.state, editor.view.dispatch)
    expect(headerCell().attrs).toMatchObject({
      bold: true,
      italic: true,
      color: 'FFFFFF',
      fill: '4472C4',
    })
  })

  it('LLM setTableStyle also refreshes the derived cell formatting', async () => {
    const editor = await openTable()
    const headerCell = () => editor.state.doc.child(0).child(0).child(0)
    const outcome = executeOps(editor, [
      { op: 'setTableStyle', target: { nodeType: 'table' }, styleId: null },
    ])
    expect(outcome.ok).toBe(true)
    expect(headerCell().attrs).toMatchObject({
      bold: false,
      italic: false,
      color: null,
      fill: null,
    })
    const td = editor.view.dom.querySelector('th, td') as HTMLElement
    expect(td.style.fontWeight).toBe('')
    expect(td.style.background).toBe('')
  })
})
