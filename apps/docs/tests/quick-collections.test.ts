import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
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

  it('does not fake success when no subheadings exist', () => {
    const editor = createEditor(false)
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('所有小标题取消加粗')
    expect(result?.execution.handled).toBeFalsy()
    expect(result?.execution.output).toContain('没有修改任何内容')
  })
})
