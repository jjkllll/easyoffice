import { afterEach, describe, expect, it } from 'vitest'
import { Editor, type JSONContent } from '@tiptap/core'
import { runtimePreamble } from '@easyoffice/agent-core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { createDocsSkill } from '../src/renderer/ai/docs-skill'
import { placeholderInstruction } from '../src/renderer/ai/redact'

const editors: Editor[] = []
function makeEditor(content: JSONContent[]): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: { type: 'doc', content },
  })
  editors.push(editor)
  return editor
}
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})
const NUM_IDS = { bullet: null, ordered: null }

describe('Docs system prompt budget and dynamic context', () => {
  it('sends only the compact core; media/redaction notes move to the turn context', () => {
    const editor = makeEditor([
      {
        type: 'docParagraph',
        attrs: { docxIndex: null },
        content: [
          { type: 'text', text: 'call ' },
          { type: 'text', text: '13800138000', marks: [{ type: 'redaction', attrs: { label: 'phone' } }] },
        ],
      },
    ])
    const skill = createDocsSkill(
      () => editor,
      () => NUM_IDS,
      undefined,
      undefined,
      undefined,
      () => false,
      undefined,
      undefined,
      undefined,
      undefined,
      () => false,
    )
    // Worst-case language suffix (French is the longest AI_LANG_DIRECTIVES entry).
    const total = (runtimePreamble() + skill.systemPrompt + 'x'.repeat(121)).length
    console.log('DOCS-SYSTEM-WITH-DYNAMIC', total)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).not.toContain('currently unavailable')
    expect(skill.systemPrompt).not.toContain('withheld from you')
    const context = skill.buildContext!()
    expect(context).toContain('generate_image is currently unavailable')
    expect(context).toContain('analyze_media is currently unavailable')
    expect(context).toContain(placeholderInstruction(['phone']))
    expect(context).toContain('{{phone}}')
  })
})
