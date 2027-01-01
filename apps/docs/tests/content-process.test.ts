// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import type { AgentTransport } from '@easyoffice/agent-core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import {
  applyContentEdits,
  buildContentPrompt,
  buildContentScope,
  deterministicRemoveEdits,
  parseContentModelResponse,
  parseContentProcessIntent,
  planForContentAction,
  resolveRemoveOps,
  streamContentPrompt,
} from '../src/renderer/ai/content-process'

const editors: Editor[] = []

function makeEditor(lines: string[]): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: lines.map((text) => ({
        type: 'docParagraph',
        attrs: { docxIndex: null, styleId: 'Normal' },
        content: text ? [{ type: 'text', text }] : [],
      })),
    },
  })
  editors.push(editor)
  return editor
}

const docText = (editor: Editor): string =>
  editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n')

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

describe('content process intent routing', () => {
  it('recognizes remove, fill and extract actions with scope and options', () => {
    expect(parseContentProcessIntent('去掉整张试卷的答案', { hasSelection: false })).toEqual({
      action: 'remove-answers',
      scope: 'document',
      options: { removeAnswers: true, removeAnalysis: true },
    })
    expect(parseContentProcessIntent('把选中的答案去掉，保留解析', { hasSelection: true })).toEqual({
      action: 'remove-answers',
      scope: 'selection',
      options: { removeAnswers: true, removeAnalysis: false },
    })
    expect(parseContentProcessIntent('在空白处填写答案', { hasSelection: true })).toEqual({
      action: 'fill-answers',
      scope: 'selection',
      options: { removeAnswers: false, removeAnalysis: false },
    })
    expect(parseContentProcessIntent('提取这份试卷的答案', { hasSelection: false })).toEqual({
      action: 'extract-answers',
      scope: 'document',
      options: { removeAnswers: false, removeAnalysis: false },
    })
    expect(parseContentProcessIntent('只去掉解析', { hasSelection: true })).toEqual({
      action: 'remove-answers',
      scope: 'selection',
      options: { removeAnswers: false, removeAnalysis: true },
    })
  })

  it('leaves ordinary questions to conversation and asks for scope when it is unclear', () => {
    expect(parseContentProcessIntent('帮我看看这份试卷怎么样', { hasSelection: true })).toBeNull()
    expect(parseContentProcessIntent('这道题的答案是什么', { hasSelection: false })).toBeNull()
    expect(parseContentProcessIntent('去掉答案的字体颜色', { hasSelection: true })).toBeNull()
    expect(parseContentProcessIntent('这道题的答案是什么', { hasSelection: true })).toEqual({
      action: 'extract-answers',
      scope: 'selection',
      options: { removeAnswers: false, removeAnalysis: false },
    })
    expect(parseContentProcessIntent('填写答案', { hasSelection: false })).toEqual({
      action: 'fill-answers',
      scope: null,
      options: { removeAnswers: false, removeAnalysis: false },
    })
    expect(planForContentAction('extract-answers', { hasSelection: true })).toEqual({
      action: 'extract-answers',
      scope: 'selection',
      options: { removeAnswers: false, removeAnalysis: false },
    })
  })
})

describe('content process scope and removals', () => {
  it('removes standard answer and analysis paragraphs and keeps questions intact', () => {
    const editor = makeEditor([
      '1. 中国的首都是哪里？',
      'A. 上海 B. 北京',
      '答案：B',
      '解析：北京是中国的首都。',
      '2. 中国的首都是 ______。',
    ])
    const scope = buildContentScope(editor, 'document', 'remove-answers')
    const edits = deterministicRemoveEdits(scope, { removeAnswers: true, removeAnalysis: true })
    expect(edits.map((edit) => edit.preview)).toEqual(['答案：B', '解析：北京是中国的首都。'])
    const applied = applyContentEdits(editor, edits)
    expect(applied.ok).toBe(true)
    const text = docText(editor)
    expect(text).not.toContain('答案：B')
    expect(text).not.toContain('解析：')
    expect(text).toContain('1. 中国的首都是哪里？')
    expect(text).toContain('2. 中国的首都是 ______。')
  })

  it('keeps analysis when the user asks to keep it and removes inline answer markers', () => {
    const editor = makeEditor(['1. 北京（答案：B）是中国的首都。', '解析：北京是首都。'])
    const scope = buildContentScope(editor, 'document', 'remove-answers')
    const edits = deterministicRemoveEdits(scope, { removeAnswers: true, removeAnalysis: false })
    expect(edits.map((edit) => edit.preview)).toEqual(['（答案：B）'])
    const applied = applyContentEdits(editor, edits)
    expect(applied.ok).toBe(true)
    expect(docText(editor)).toContain('1. 北京是中国的首都。')
    expect(docText(editor)).toContain('解析：北京是首都。')
  })

  it('rejects whole-block deletion when only part of the block is selected', () => {
    const editor = makeEditor(['答案：B', '1. 题目'])
    editor.commands.setTextSelection({ from: 2, to: 4 })
    const scope = buildContentScope(editor, 'selection', 'remove-answers')
    expect(scope.blocks[0]!.wholeBlock).toBe(false)
    expect(deterministicRemoveEdits(scope, { removeAnswers: true, removeAnalysis: true })).toEqual([])
  })
})

describe('content process model contract', () => {
  it('fills blanks from model JSON and applies the structured edits', () => {
    const editor = makeEditor(['1. （ ）是中国的首都。', '2. ____ 是中国的经济中心。'])
    const scope = buildContentScope(editor, 'document', 'fill-answers')
    expect(scope.blanks).toHaveLength(2)
    expect(scope.text).toContain('{{BLANK:1}}')
    expect(scope.text).toContain('{{BLANK:2}}')
    const prompt = buildContentPrompt('fill-answers', scope, {
      removeAnswers: false,
      removeAnalysis: false,
    })
    expect(prompt.user).toContain('{{BLANK:1}}')
    expect(prompt.system).toContain('JSON')
    const outcome = parseContentModelResponse(
      'fill-answers',
      '```json\n{"fills":[{"id":1,"answer":"北京","confidence":0.95},{"id":2,"answer":"上海","confidence":0.4}],"warnings":[]}\n```',
      scope,
      { removeAnswers: false, removeAnalysis: false },
    )
    expect(outcome.fills).toHaveLength(2)
    const applied = applyContentEdits(editor, outcome.fills!.map((fill) => fill.edit))
    expect(applied.ok).toBe(true)
    expect(docText(editor)).toContain('（北京）是中国的首都。')
    expect(docText(editor)).toContain('上海 是中国的经济中心。')
  })

  it('extracts answers without touching the document', () => {
    const editor = makeEditor(['1. 中国的首都是？ A. 上海 B. 北京'])
    const scope = buildContentScope(editor, 'document', 'extract-answers')
    const before = docText(editor)
    const outcome = parseContentModelResponse(
      'extract-answers',
      '{"answers":[{"number":"1","answer":"B","source":"derived"}],"warnings":[]}',
      scope,
      { removeAnswers: false, removeAnalysis: false },
    )
    expect(outcome.answers).toEqual([{ number: '1', answer: 'B', source: 'derived' }])
    expect(docText(editor)).toBe(before)
  })

  it('validates model remove-text operations against the scoped block text', () => {
    const editor = makeEditor(['1. 北京（答案：B）是中国的首都。'])
    const scope = buildContentScope(editor, 'document', 'remove-answers')
    const resolved = resolveRemoveOps(scope, [
      { kind: 'remove-text', block: 'b0', find: '（答案：B）', occurrence: 1 },
    ])
    expect(resolved.edits).toHaveLength(1)
    expect(resolved.warnings).toEqual([])
    expect(() =>
      parseContentModelResponse(
        'remove-answers',
        JSON.stringify({ ops: [{ kind: 'remove-text', block: 'b0', find: '不存在的文字' }], warnings: [] }),
        scope,
        { removeAnswers: true, removeAnalysis: true },
      ),
    ).toThrow(/no removable/)
  })
})

describe('content process transport contract', () => {
  it('sends one small user message and no tools or history', async () => {
    const editor = makeEditor(['1. 中国的首都是？'])
    const scope = buildContentScope(editor, 'document', 'extract-answers')
    const prompt = buildContentPrompt('extract-answers', scope, {
      removeAnswers: false,
      removeAnalysis: false,
    })
    let captured: unknown = null
    const transport: AgentTransport = {
      stream(request, callbacks) {
        captured = request
        callbacks.onDelta('{"answers":[]}')
        callbacks.onDone()
        return { cancel() {} }
      },
    }
    const result = await streamContentPrompt(transport, prompt).result
    expect(result).toEqual({ ok: true, text: '{"answers":[]}' })
    const request = captured as { system: string; messages: unknown[]; tools: unknown[] }
    expect(request.messages).toHaveLength(1)
    expect(request.tools).toEqual([])
    expect(request.system).toContain('JSON')
    expect(JSON.stringify(request.messages)).toContain('1. 中国的首都是？')
  })
})
