import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runDocsMacro } from '../src/renderer/macros/host'

/** The ai template: one model call through the bridge, then a deterministic replace. */

const editors = new Set<Editor>()
const ORIGINAL = '这是一段很啰嗦的文字，需要改得更简洁一些。'
const POLISHED = '这段文字需要更简洁。'

afterEach(() => {
  for (const editor of editors) editor.destroy()
  editors.clear()
  Reflect.deleteProperty(window, 'macroApi')
})

function doc(): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: [
        {
          type: 'docParagraph',
          attrs: { docxIndex: null },
          content: [{ type: 'text', text: ORIGINAL }],
        },
      ],
    },
  })
  editors.add(editor)
  return editor
}

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.includes('ai-polish'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

describe('ai-polish macro', () => {
  it('sends one ai step and replaces the original text', async () => {
    let captured: { kind: string; input: { prompt: string } } | undefined
    const runStep = vi.fn(async (request: { kind: string; input: { prompt: string } }) => {
      captured = request
      return { ok: true, changed: 0, data: { text: POLISHED } }
    })
    Object.defineProperty(window, 'macroApi', {
      configurable: true,
      value: { runStep } as unknown as Window['macroApi'],
    })
    const editor = doc()
    const report = await runDocsMacro(editor, macro(), {
      inputs: { find: ORIGINAL, style: '简洁' },
    })
    expect(report.ok).toBe(true)
    expect(runStep).toHaveBeenCalledTimes(1)
    expect(captured?.kind).toBe('ai')
    expect(captured?.input.prompt).toContain('简洁')
    expect(captured?.input.prompt).toContain(ORIGINAL)

    const json = JSON.stringify(editor.getJSON())
    expect(json).toContain(POLISHED)
    expect(json).not.toContain(ORIGINAL)
  })

  it('does not call the model on a dry run', async () => {
    const runStep = vi.fn()
    Object.defineProperty(window, 'macroApi', {
      configurable: true,
      value: { runStep } as unknown as Window['macroApi'],
    })
    const parsed = macro()
    const report = await runDocsMacro(doc(), parsed, {
      dryRun: true,
      inputs: { find: ORIGINAL, style: '简洁' },
    })
    expect(report.ok).toBe(true)
    expect(runStep).not.toHaveBeenCalled()
  })

  it('fails the run when the ai step fails', async () => {
    Object.defineProperty(window, 'macroApi', {
      configurable: true,
      value: {
        runStep: async () => ({ ok: false, error: 'no key' }),
      } as unknown as Window['macroApi'],
    })
    const report = await runDocsMacro(doc(), macro(), {
      inputs: { find: ORIGINAL, style: '简洁' },
    })
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toMatch(/no key/)
  })
})
