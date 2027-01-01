import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { executeTool } from '../src/renderer/ai/tools'

/**
 * The two tools that make the command surface reachable by a sentence:
 *  - find_replace replaces every match in one undoable step and reports the count,
 *  - run_command hands an id to the app's own dispatcher (spied here).
 */

const liveEditors: Editor[] = []

function createEditor(lines: string[]): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: lines.map((line) => ({
        type: 'docParagraph',
        attrs: { docxIndex: null },
        content: [{ type: 'text', text: line }],
      })),
    },
  })
  liveEditors.push(editor)
  return editor
}

afterEach(() => {
  for (const editor of liveEditors.splice(0)) editor.destroy()
})

const NUM_IDS = { bullet: null, ordered: null }

describe('find_replace', () => {
  it('replaces every match across paragraphs and reports the count', async () => {
    const editor = createEditor(['甲方要付款。', '甲方和甲方都要签字。', '与甲方无关。'])
    const result = await executeTool(
      editor,
      { id: 'r1', name: 'find_replace', input: { find: '甲方', replace: '乙方' } },
      NUM_IDS,
    )
    expect(result.isError).toBeFalsy()
    expect(result.mutated).toBe(true)
    expect(editor.getText()).not.toContain('甲方')
    expect(editor.getText().match(/乙方/g)).toHaveLength(4)
    expect(result.summary).toContain('4')
    editor.commands.undo()
    expect(editor.getText()).toContain('甲方')
  })

  it('says nothing matched instead of claiming an edit', async () => {
    const editor = createEditor(['nothing here'])
    const result = await executeTool(
      editor,
      { id: 'r2', name: 'find_replace', input: { find: '甲方', replace: '乙方' } },
      NUM_IDS,
    )
    expect(result.mutated).toBe(false)
    expect(result.output).toContain('没有找到')
  })
})

describe('print_document', () => {
  it('spools through the host and reports what happened', async () => {
    const editor = createEditor(['text'])
    const print = vi.fn(async () => ({ status: 'printed' as const }))
    const result = await executeTool(
      editor,
      { id: 'p1', name: 'print_document', input: { pages: '1-2', copies: 2, duplex: 'longEdge' } },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      print,
    )
    expect(print).toHaveBeenCalledWith(
      expect.objectContaining({ copies: 2, duplex: 'longEdge', pages: [1, 2] }),
    )
    expect(result.output).toContain('已提交打印')
  })

  it('says the person must choose when there is no printer', async () => {
    const editor = createEditor(['text'])
    const print = vi.fn(async () => ({ status: 'no-printer' as const }))
    const result = await executeTool(
      editor,
      { id: 'p2', name: 'print_document', input: {} },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      print,
    )
    expect(result.output).toContain('没有可用的打印机')
    expect(result.isError).toBeFalsy()
  })

  it('normalizes natural-language print pages before calling the host', async () => {
    const editor = createEditor(['text'])
    const print = vi.fn(async () => ({ status: 'printed' as const }))
    const result = await executeTool(
      editor,
      { id: 'p3', name: 'print_document', input: { pages: '第2、4页两张' } },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      print,
      undefined,
      { pageCount: 5, currentPage: 1 },
    )
    expect(print).toHaveBeenCalledWith(
      expect.objectContaining({ pages: [2, 4], copies: 2, duplex: 'simplex' }),
    )
    expect(result.output).toContain('第2、4页')
  })
})

describe('run_command', () => {
  it('hands a known command id to the app dispatcher', async () => {
    const editor = createEditor(['text'])
    const run = vi.fn()
    const result = await executeTool(
      editor,
      { id: 'c1', name: 'run_command', input: { id: 'align-center' } },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      run,
    )
    expect(run).toHaveBeenCalledWith('align-center', undefined)
    expect(result.mutated).toBe(true)
  })

  it('does not claim success for a selection-only font command with no selection', async () => {
    const editor = createEditor(['text'])
    const run = vi.fn()
    const result = await executeTool(
      editor,
      { id: 'c3', name: 'run_command', input: { id: 'font-grow' } },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      run,
    )
    expect(run).toHaveBeenCalledWith('font-grow', undefined)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('apply_ops')
  })

  it('refuses an unknown id and never pretends to have run it', async () => {
    const editor = createEditor(['text'])
    const run = vi.fn()
    const result = await executeTool(
      editor,
      { id: 'c2', name: 'run_command', input: { id: 'not-a-command' } },
      NUM_IDS,
      undefined,
      undefined,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      run,
    )
    expect(run).not.toHaveBeenCalled()
    expect(result.isError).toBe(true)
  })

  it('lists command ids for the model without dumping the catalogue', async () => {
    const editor = createEditor(['text'])
    const result = await executeTool(
      editor,
      { id: 'c3', name: 'list_commands', input: { filter: 'align', limit: 10 } },
      NUM_IDS,
    )
    expect(result.output).toContain('align-center')
    expect(result.output.split(',').length).toBeLessThanOrEqual(10)
  })
})
