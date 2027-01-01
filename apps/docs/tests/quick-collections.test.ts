import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import type { StyleInfo } from '@easyoffice/docx-engine'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { effectiveFormat } from '../src/renderer/editor/format-toggle'
import { createDecideSkill, type DecideDeps } from '../src/renderer/macros/decide-skill'
import { matchDocsQuickIntent } from '../src/renderer/macros/quick-command'
import { resolveTarget } from '../src/renderer/macros/skill-params'

const liveEditors: Editor[] = []
afterEach(() => {
  for (const editor of liveEditors.splice(0)) editor.destroy()
})

function heading(level: number, text: string) {
  return {
    type: 'docHeading',
    attrs: { level, docxIndex: null },
    content: [{ type: 'text', text, marks: [{ type: 'bold' }] }],
  }
}

function createEditor(withSubheadings = true): Editor {
  const content = {
    type: 'doc',
    content: [
      heading(1, 'Report title'),
      ...(withSubheadings ? [heading(2, 'Section'), heading(3, 'Subsection')] : []),
      { type: 'docParagraph', attrs: { docxIndex: null }, content: [{ type: 'text', text: 'Body' }] },
    ],
  }
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content,
  })
  liveEditors.push(editor)
  return editor
}

function deps(editor: Editor): DecideDeps {
  return {
    enabled: () => false,
    decisionShadow: () => true,
    route: async () => { throw new Error('must not route') },
    editor: () => editor,
  }
}

function boldByLevel(editor: Editor): Map<number, boolean> {
  const out = new Map<number, boolean>()
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'docHeading') return true
    let bold = false
    node.forEach((child) => {
      if (child.marks.some((mark) => mark.type.name === 'bold')) bold = true
    })
    out.set(Number(node.attrs.level), bold)
    return false
  })
  return out
}

describe('Docs collection quick commands', () => {
  it('resolves collection targets', () => {
    expect(resolveTarget('所有小标题取消加粗', false)).toEqual({
      nodeType: 'docHeading',
      headingLevels: [2, 3, 4, 5, 6],
    })
    expect(resolveTarget('所有标题取消加粗', false)).toEqual({ nodeType: 'docHeading' })
    expect(resolveTarget('二级标题取消加粗', false)).toEqual({
      nodeType: 'docHeading',
      headingLevel: 2,
    })
    expect(resolveTarget('所有正文取消加粗', false)).toEqual({ nodeType: 'docParagraph' })
    expect(resolveTarget('取消标题加粗', false)).toEqual({
      nodeType: 'docHeading',
      headingLevel: 1,
    })
  })

  it('matches all-subheadings and all-headings commands without the model', () => {
    expect(matchDocsQuickIntent('所有小标题取消加粗')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('取消所有小标题的加粗')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('所有正文加粗')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('所有标题改成红色')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('所有小标题取消加粗并改成红色')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('所有小标题的粗体去掉')?.skillId).toBe('docs.text.format')
    expect(matchDocsQuickIntent('所有正文居中')?.skillId).toBe('docs.set-alignment')
    expect(matchDocsQuickIntent('所有正文首行缩进2字符')?.skillId).toBe('docs.set-indent')
    expect(matchDocsQuickIntent('所有正文改成项目符号')?.skillId).toBe('docs.set-list')
    expect(matchDocsQuickIntent('所有二级标题改成三级标题')?.skillId).toBe('docs.set-heading-level')
    expect(matchDocsQuickIntent('所有正文取消居中')?.skillId).toBe('docs.set-alignment')
    expect(matchDocsQuickIntent('取消所有小标题的居中')?.skillId).toBe('docs.set-alignment')
    expect(matchDocsQuickIntent('所有正文取消首行缩进')?.skillId).toBe('docs.set-indent')
    expect(matchDocsQuickIntent('取消所有小标题的首行缩进')?.skillId).toBe('docs.set-indent')
    expect(matchDocsQuickIntent('加粗、居中')).toBeNull()
  })

  it('removes bold from H2/H3 subheadings while keeping H1 bold, silently', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有小标题取消加粗')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.mutated).toBe(true)
    expect(result?.execution.silent).toBe(true)
    const bold = boldByLevel(editor)
    expect(bold.get(1)).toBe(true)
    expect(bold.get(2)).toBe(false)
    expect(bold.get(3)).toBe(false)
  })

  it('cancels style-inherited bold without downgrading the heading or losing its style', () => {
    const styles = new Map<string, StyleInfo>([
      [
        'Normal',
        { styleId: 'Normal', name: 'Normal', type: 'paragraph', isDefault: true },
      ],
      [
        'Heading2',
        {
          styleId: 'Heading2',
          name: 'heading 2',
          type: 'paragraph',
          headingLevel: 2,
          display: { bold: true },
        },
      ],
      [
        'Heading3',
        {
          styleId: 'Heading3',
          name: 'heading 3',
          type: 'paragraph',
          headingLevel: 3,
          display: { bold: true },
        },
      ],
    ])
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: editorExtensions,
      content: {
        type: 'doc',
        content: [
          {
            type: 'docHeading',
            attrs: { level: 2, styleId: 'Heading2' },
            content: [{ type: 'text', text: 'Section' }],
          },
          {
            type: 'docHeading',
            attrs: { level: 3, styleId: 'Heading3' },
            content: [{ type: 'text', text: 'Subsection', marks: [{ type: 'bold' }] }],
          },
          {
            type: 'docParagraph',
            attrs: { styleId: 'Normal' },
            content: [{ type: 'text', text: 'Body', marks: [{ type: 'bold' }] }],
          },
        ],
      },
    })
    liveEditors.push(editor)
    editor.storage.listNumbering.styles = styles
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('取消所有小标题的加粗')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.mutated).toBe(true)
    expect(result?.execution.silent).toBe(true)
    for (const index of [0, 1]) {
      const block = editor.state.doc.child(index)
      expect(block.type.name).toBe('docHeading')
      expect(Number(block.attrs.level)).toBe(index === 0 ? 2 : 3)
      expect(block.attrs.styleId).toBe(index === 0 ? 'Heading2' : 'Heading3')
      const text = block.firstChild!
      expect(text.marks.some((mark) => mark.type.name === 'bold')).toBe(false)
      const style = text.marks.find((mark) => mark.type.name === 'docTextStyle')
      expect(style?.attrs.boldOff).toBe(true)
      expect(effectiveFormat(block, text.marks, 'bold', styles)).toBe(false)
    }
    const body = editor.state.doc.child(2).firstChild!
    expect(body.marks.some((mark) => mark.type.name === 'bold')).toBe(true)
    expect(
      (editor.view.dom.querySelector('h2 span') as HTMLElement | null)?.style.fontWeight,
    ).toBe('normal')
  })

  it('all-headings removes bold from every heading', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有标题取消加粗')
    expect(result?.execution.handled).toBe(true)
    const bold = boldByLevel(editor)
    expect(bold.get(1)).toBe(false)
    expect(bold.get(2)).toBe(false)
    expect(bold.get(3)).toBe(false)
  })

  it('combines same-target formatting clauses deterministically', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有小标题取消加粗并改成红色')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.silent).toBe(true)
    const bold = boldByLevel(editor)
    expect(bold.get(2)).toBe(false)
    expect(bold.get(3)).toBe(false)
    expect(bold.get(1)).toBe(true)
  })

  it('understands reversed removal phrasing and still removes bold', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有小标题的粗体去掉')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.silent).toBe(true)
    const bold = boldByLevel(editor)
    expect(bold.get(1)).toBe(true)
    expect(bold.get(2)).toBe(false)
    expect(bold.get(3)).toBe(false)
  })

  it('executes two different-target quick clauses in one deterministic batch', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('先取消所有小标题加粗，再把所有正文改成宋体')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.silent).toBe(true)
    const bold = boldByLevel(editor)
    expect(bold.get(1)).toBe(true)
    expect(bold.get(2)).toBe(false)
    expect(bold.get(3)).toBe(false)
    expect(JSON.stringify(editor.state.doc.toJSON())).toContain('宋体')
  })

  it('executes paragraph, list and heading-level quick commands silently', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const headingResult = tool.executeQuickIntent('所有二级标题改成三级标题')
    expect(headingResult?.execution.handled).toBe(true)
    expect(headingResult?.execution.silent).toBe(true)
    const levels: number[] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'docHeading') levels.push(Number(node.attrs.level))
    })
    expect(levels.sort()).toEqual([1, 3, 3])

    const indentResult = tool.executeQuickIntent('所有正文首行缩进2字符')
    expect(indentResult?.execution.handled).toBe(true)
    expect(indentResult?.execution.silent).toBe(true)
    expect(JSON.stringify(editor.state.doc.toJSON())).toContain('indentFirstLine')

    const alignResult = tool.executeQuickIntent('所有正文居中')
    expect(alignResult?.execution.handled).toBe(true)
    expect(JSON.stringify(editor.state.doc.toJSON())).toContain('center')

    const listResult = tool.executeQuickIntent('所有正文改成项目符号')
    expect(listResult?.execution.handled).toBe(true)
    expect(listResult?.execution.silent).toBe(true)
    expect(JSON.stringify(editor.state.doc.toJSON())).toContain('docListItem')
  })

  it('cancels alignment and indentation with explicit neutral values', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    expect(tool.executeQuickIntent('所有正文居中')?.execution.handled).toBe(true)
    const centered = tool.executeQuickIntent('所有正文取消居中')
    expect(centered?.execution.handled).toBe(true)
    expect(centered?.execution.silent).toBe(true)
    expect(editor.state.doc.child(3).attrs.align).toBe('left')

    expect(tool.executeQuickIntent('所有正文首行缩进2字符')?.execution.handled).toBe(true)
    const cleared = tool.executeQuickIntent('所有正文取消首行缩进')
    expect(cleared?.execution.handled).toBe(true)
    expect(editor.state.doc.child(3).attrs.indentFirstLine).toBe(0)
    expect(editor.state.doc.child(3).attrs.indentFirstLineChars).toBeNull()
  })

  it('does not fake success when no subheadings exist', () => {
    const editor = createEditor(false)
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有小标题取消加粗')
    expect(result?.execution.handled).toBeFalsy()
    expect(result?.execution.output).toContain('没有修改任何内容')
  })

  it('executes natural-language print quickly with pages and copies', async () => {
    const editor = createEditor()
    let printed: unknown
    const tool = createDecideSkill({
      ...deps(editor),
      print: async (request) => {
        printed = request
        return { status: 'printed' as const }
      },
      printContext: () => ({ pageCount: 4, currentPage: 1 }),
    })
    const result = await tool.executeQuickAsync('打印2，4页两张')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.silent).toBe(false)
    expect(result?.execution.output).toContain('已提交打印')
    expect(printed).toMatchObject({ pages: [2, 4], copies: 2, duplex: 'simplex' })
    const first = await tool.executeQuickAsync('把第一页打印')
    expect(first?.execution.handled).toBe(true)
    expect(printed).toMatchObject({ pages: [1], copies: 1 })
  })
})
