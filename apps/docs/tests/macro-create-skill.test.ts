import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { createMacroSkill } from '../src/renderer/macros/create-macro-skill'

/** create_macro must validate before it opens the editor, and never save by itself. */

const editors = new Set<Editor>()

afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors.clear()
})

function editor(): Editor {
  const instance = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: [
        {
          type: 'docParagraph',
          attrs: { docxIndex: null },
          content: [{ type: 'text', text: '正文' }],
        },
      ],
    },
  })
  editors.add(instance)
  return instance
}

const VALID = `// 测试宏
// 作用：把正文设成小四
{
  id: "docs.test-format",
  app: "docs",
  name: "测试排版",
  version: 1,
  requires: ["docs.ops@1"],
  scope: "document",
  steps: [
    {
      kind: "docOps",
      ops: [
        { op: "setFont", target: { nodeType: "docParagraph" }, fontSize: 12 },
      ],
    },
  ],
}
`

function call(text: string) {
  return { id: '1', name: 'create_macro', input: { text } }
}

describe('create_macro skill', () => {
  it('opens a valid macro without saving it', async () => {
    const open = vi.fn()
    const skill = createMacroSkill({ open })
    const result = await skill.executeTool(call(VALID))
    expect(result.isError).toBeFalsy()
    expect(open).toHaveBeenCalledWith(VALID)
    expect(result.output).toContain('press Save')
  })

  it('rejects a broken document and does not open the editor', async () => {
    const open = vi.fn()
    const skill = createMacroSkill({ open })
    const result = await skill.executeTool(call('{ id: "x" '))
    expect(result.isError).toBe(true)
    expect(open).not.toHaveBeenCalled()
  })

  it('rejects an unknown op capability misuse structurally (bad kind)', async () => {
    const open = vi.fn()
    const skill = createMacroSkill({ open })
    const result = await skill.executeTool(
      call(VALID.replace('kind: "docOps"', 'kind: "sheetOps"')),
    )
    expect(result.isError).toBe(true)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens but reports a failed dry run so the model can fix it', async () => {
    const open = vi.fn()
    const skill = createMacroSkill({ open, preview: async () => ['op #0: boom'] })
    const result = await skill.executeTool(call(VALID))
    expect(open).toHaveBeenCalledWith(VALID)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('dry run failed')
  })

  it('runs a real dry run through the live editor', async () => {
    const open = vi.fn()
    const skill = createMacroSkill({
      open,
      preview: async (text) => {
        const { parseMacro } = await import('../../../packages/macros/src')
        const { runDocsMacro } = await import('../src/renderer/macros/host')
        const parsed = parseMacro(text)
        if (!parsed.ok) return [parsed.error]
        const report = await runDocsMacro(editor(), parsed.parsed.macro, { dryRun: true })
        return report.ok ? [] : [report.stop?.message ?? 'failed']
      },
    })
    const result = await skill.executeTool(call(VALID))
    expect(result.isError).toBeFalsy()
    expect(open).toHaveBeenCalled()
  })
})
