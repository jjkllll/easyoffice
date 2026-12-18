import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { buildExtensions } from '../src/renderer/editor/extensions'
import { createMarkdownDecideSkill } from '../src/renderer/macros/decide-skill'

const editors: Editor[] = []
afterEach(() => { for (const e of editors.splice(0)) e.destroy() })

function createEditor(md: string): Editor {
  const editor = new Editor({
    extensions: buildExtensions({
      slashController: { onOpen: () => {}, onUpdate: () => {}, onKeyDown: () => false, onClose: () => {} },
      slashItems: () => [],
    }),
    content: '',
  })
  editor.commands.setContent(md, { contentType: 'markdown' })
  editors.push(editor)
  return editor
}

describe('Markdown decide live editor', () => {
  it('turns the selected block into a quote with the real macro host', async () => {
    const editor = createEditor('alpha beta')
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
    const tool = createMarkdownDecideSkill({
      enabled: () => true,
      decisionShadow: () => false,
      route: async () => ({
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'markdown.quote', label: '选中转引用' },
        confidence: 0.9,
        alternatives: [],
        latencyMs: 1,
      }),
      deps: { getEditor: () => editor, getFrontmatter: () => '', setFrontmatter: () => {} } as never,
    })
    const out = await tool.executeIntent('把选中的变成引用')
    console.log('LIVE_DECIDE', JSON.stringify(out), editor.getMarkdown())
    expect(out.handled).toBe(true)
    expect(editor.getMarkdown()).toContain('>')
  })
})