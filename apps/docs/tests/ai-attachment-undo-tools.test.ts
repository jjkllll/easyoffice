import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { StyleInfo } from '@easyoffice/docx-engine'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { executeTool } from '../src/renderer/ai/tools'
import type { AttachmentMeta } from '../src/shared/ipc'

const NUM_IDS = { bullet: '1', ordered: '2' }
const editors: Editor[] = []
const originalDesktop = (window as unknown as { desktop?: unknown }).desktop

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
  ;(window as unknown as { desktop?: unknown }).desktop = originalDesktop
  vi.restoreAllMocks()
})

const track = (editor: Editor): Editor => {
  editors.push(editor)
  return editor
}

const styles = new Map<string, StyleInfo>([
  [
    'Normal',
    { styleId: 'Normal', name: 'Normal', type: 'paragraph', isDefault: true } as StyleInfo,
  ],
  [
    'Body',
    {
      styleId: 'Body',
      name: 'Body',
      type: 'paragraph',
      display: { sizeHalfPoints: 24 },
    } as StyleInfo,
  ],
  [
    'Heading1',
    {
      styleId: 'Heading1',
      name: 'heading 1',
      type: 'paragraph',
      headingLevel: 1,
      display: { bold: true, sizeHalfPoints: 32 },
    } as StyleInfo,
  ],
  [
    'ListParagraph',
    { styleId: 'ListParagraph', name: 'List Paragraph', type: 'paragraph' } as StyleInfo,
  ],
])

const attachment = (name = 'source.docx'): AttachmentMeta => ({
  path: `C:/tmp/${name}`,
  name,
  ext: name.split('.').pop() ?? '',
  sizeBytes: 2048,
})

const runTool = (
  editor: Editor,
  name: string,
  input: Record<string, unknown>,
  attachments: AttachmentMeta[] = [],
) =>
  executeTool(
    editor,
    { id: 'call', name, input },
    NUM_IDS,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => attachments,
  )

const anchorEditor = () => {
  const editor = track(
    new Editor({
      element: document.createElement('div'),
      extensions: editorExtensions,
      content: {
        type: 'doc',
        content: [
          {
            type: 'docParagraph',
            attrs: { docxIndex: null, styleId: 'Body', align: 'center', lineSpacing: 1.5 },
            content: [
              {
                type: 'text',
                text: 'Anchor paragraph',
                marks: [
                  { type: 'bold' },
                  {
                    type: 'docTextStyle',
                    attrs: {
                      font: 'SimSun',
                      fontAscii: 'Times New Roman',
                      sizeHalfPoints: 24,
                      color: '333333',
                    },
                  },
                ],
              },
            ],
          },
          {
            type: 'docParagraph',
            attrs: { docxIndex: null, styleId: 'Body' },
            content: [{ type: 'text', text: 'Other paragraph' }],
          },
        ],
      } as never,
    }),
  )
  editor.storage.listNumbering.styles = styles
  return editor
}

describe('insert_attachment_content tool', () => {
  it('copies attachment text directly after the target and inherits current paragraph formatting', async () => {
    const source = [
      'First line',
      'Second line',
      '# Section title',
      '- Item one',
      '- Item two',
      '',
    ].join('\n')
    const readAttachment = vi.fn(async (_path: string, offset: number) => {
      // serve two pages so the tool has to concatenate the whole attachment
      const chunks = [source.slice(0, 22), source.slice(22)]
      const text = offset === 0 ? chunks[0] : offset === chunks[0]!.length ? chunks[1] : ''
      return { ok: true, name: 'source.docx', totalChars: source.length, offset, text }
    })
    ;(window as unknown as { desktop?: unknown }).desktop = { readAttachment }
    const editor = anchorEditor()
    const result = await runTool(
      editor,
      'insert_attachment_content',
      { attachmentIndex: 0, afterText: 'Anchor paragraph' },
      [attachment()],
    )
    expect(result.isError).toBeFalsy()
    expect(result.mutated).toBe(true)
    expect(readAttachment).toHaveBeenCalledTimes(2)

    const doc = editor.state.doc
    expect(doc.childCount).toBe(7)
    expect(doc.child(0).textContent).toBe('Anchor paragraph')
    expect(doc.child(1).textContent).toBe('First line')
    expect(doc.child(2).textContent).toBe('Second line')
    expect(doc.child(3).type.name).toBe('docHeading')
    expect(doc.child(3).attrs.level).toBe(1)
    expect(doc.child(3).attrs.styleId).toBe('Heading1')
    expect(doc.child(3).textContent).toBe('Section title')
    expect(doc.child(4).type.name).toBe('docListItem')
    expect(doc.child(4).attrs.kind).toBe('bullet')
    expect(doc.child(4).attrs.numId).toBe('1')
    expect(doc.child(4).attrs.styleId).toBe('ListParagraph')
    expect(doc.child(4).textContent).toBe('Item one')
    expect(doc.child(5).textContent).toBe('Item two')
    expect(doc.child(6).textContent).toBe('Other paragraph')

    const body = doc.child(1)
    expect(body.attrs.styleId).toBe('Body')
    expect(body.attrs.align).toBe('center')
    expect(body.attrs.lineSpacing).toBe(1.5)
    const textNode = body.firstChild!
    expect(textNode.marks.some((m) => m.type.name === 'bold')).toBe(true)
    const style = textNode.marks.find((m) => m.type.name === 'docTextStyle')
    expect(style?.attrs).toMatchObject({
      font: 'SimSun',
      fontAscii: 'Times New Roman',
      sizeHalfPoints: 24,
      color: '333333',
    })
    // copied text is not given the anchor's style as a direct heading mark
    expect(doc.child(3).firstChild!.marks.some((m) => m.type.name === 'bold')).toBe(false)
  })

  it('returns an error without touching the document when the anchor text does not exist', async () => {
    ;(window as unknown as { desktop?: unknown }).desktop = {
      readAttachment: vi.fn(async () => ({
        ok: true,
        totalChars: 4,
        offset: 0,
        text: 'Body',
      })),
    }
    const editor = anchorEditor()
    const before = editor.state.doc
    const result = await runTool(
      editor,
      'insert_attachment_content',
      { attachmentIndex: 0, afterText: 'missing paragraph' },
      [attachment()],
    )
    expect(result.isError).toBe(true)
    expect(editor.state.doc.eq(before)).toBe(true)
  })

  it('refuses image attachments and invalid indexes explicitly', async () => {
    const editor = anchorEditor()
    const image = await runTool(editor, 'insert_attachment_content', { attachmentIndex: 0 }, [
      attachment('scan.png'),
    ])
    expect(image.isError).toBe(true)
    expect(image.output).toMatch(/image attachment/)
    const missing = await runTool(editor, 'insert_attachment_content', { attachmentIndex: 5 }, [
      attachment(),
    ])
    expect(missing.isError).toBe(true)
    expect(missing.output).toMatch(/attachmentIndex/)
  })
})

describe('undo_operations tool', () => {
  const addParagraph = (editor: Editor, text: string) => {
    const node = editor.schema.nodeFromJSON({
      type: 'docParagraph',
      attrs: { docxIndex: null },
      content: [{ type: 'text', text }],
    })
    editor.view.dispatch(closeHistory(editor.state.tr.insert(editor.state.doc.content.size, node)))
  }

  it('undoes four separate history steps in one tool call', async () => {
    const editor = track(
      new Editor({
        element: document.createElement('div'),
        extensions: editorExtensions,
        content: {
          type: 'doc',
          content: [
            {
              type: 'docParagraph',
              attrs: { docxIndex: null },
              content: [{ type: 'text', text: 'Base' }],
            },
          ],
        } as never,
      }),
    )
    for (let i = 1; i <= 4; i++) addParagraph(editor, `Edit ${i}`)
    expect(editor.state.doc.childCount).toBe(5)
    const result = await runTool(editor, 'undo_operations', { count: 4 })
    expect(result.isError).toBeFalsy()
    expect(result.mutated).toBe(true)
    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.doc.child(0).textContent).toBe('Base')
  })

  it('reports no-op when there is nothing to undo and rejects invalid counts', async () => {
    const editor = anchorEditor()
    const empty = await runTool(editor, 'undo_operations', { count: 2 })
    expect(empty.mutated).toBe(false)
    expect(empty.output).toMatch(/没有可撤销/)
    const bad = await runTool(editor, 'undo_operations', { count: 0 })
    expect(bad.isError).toBe(true)
  })
})
