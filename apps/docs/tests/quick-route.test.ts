import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import type { AgentTransport } from '@easyoffice/agent-core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import { createDecideSkill, type DecideDeps } from '../src/renderer/macros/decide-skill'
import {
  looksLikeSimpleDocsCommand,
  matchDocsQuickIntent,
} from '../src/renderer/macros/quick-command'
import {
  parseQuickLlmChoice,
  routeQuickSkillsWithLlm,
} from '@easyoffice/agent-core'
import type { SkillSpec } from '@easyoffice/local-models'

const liveEditors: Editor[] = []
afterEach(() => {
  for (const editor of liveEditors.splice(0)) editor.destroy()
})

function createEditor(withTitle = true): Editor {
  const content = {
    type: 'doc',
    content: [
      ...(withTitle
        ? [{
            type: 'docHeading',
            attrs: { level: 1, docxIndex: null },
            content: [
              {
                type: 'text',
                text: 'Quarterly report',
                marks: [{ type: 'docTextStyle', attrs: { sizeHalfPoints: 32 } }],
              },
            ],
          }]
        : []),
      {
        type: 'docParagraph',
        attrs: { docxIndex: null },
        content: [{ type: 'text', text: 'Body text' }],
      },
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

function deps(editor: Editor, route = vi.fn(async () => { throw new Error('must not route') })): DecideDeps {
  return {
    enabled: () => false,
    decisionShadow: () => true,
    route,
    editor: () => editor,
  }
}

function headingSize(editor: Editor): number | undefined {
  let size: number | undefined
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'docHeading') return true
    node.forEach((child) => {
      const mark = child.marks.find((entry) => entry.type.name === 'docTextStyle')
      if (mark && typeof mark.attrs.sizeHalfPoints === 'number') size = mark.attrs.sizeHalfPoints
    })
    return false
  })
  return size
}

function headingHasBold(editor: Editor): boolean {
  let found = false
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'docHeading') return true
    node.forEach((child) => {
      if (child.marks.some((mark) => mark.type.name === 'bold')) found = true
    })
    return false
  })
  return found
}

describe('Docs deterministic quick commands', () => {
  it('matches only whole-sentence title formatting commands', () => {
    for (const text of [
      '放大标题',
      '标题放大一档',
      '把标题的字号调大一点',
      '请把文档标题放大一档',
      '把标题改成三号',
      '标题字号设为 20 磅',
      '一级标题大一号',
    ]) {
      expect(matchDocsQuickIntent(text), text)?.toMatchObject({ skillId: 'docs.set-size' })
    }
    for (const text of [
      '加粗标题',
      '标题加粗',
      '标题取消加粗',
      '取消标题加粗',
      '斜体一级标题',
      '标题改成红色',
      '把标题字体颜色设为蓝色',
    ]) {
      expect(matchDocsQuickIntent(text), text)?.toMatchObject({ skillId: 'docs.text.format' })
    }
    for (const text of ['标题改成黑体', '把标题字体换成宋体', '标题用黑体']) {
      expect(matchDocsQuickIntent(text), text)?.toMatchObject({ skillId: 'docs.set-font' })
    }
    for (const text of [
      '解释一下放大标题',
      '为什么标题这么大',
      '放大标题后把正文改成红色',
      '写一篇关于标题放大的说明',
    ]) {
      expect(matchDocsQuickIntent(text), text).toBeNull()
    }
  })

  it('keeps the LLM fallback gate conservative', () => {
    expect(looksLikeSimpleDocsCommand('放大标题')).toBe(true)
    expect(looksLikeSimpleDocsCommand('把标题改成红色')).toBe(true)
    expect(looksLikeSimpleDocsCommand('解释一下放大标题')).toBe(false)
    expect(looksLikeSimpleDocsCommand('放大标题后把正文改成红色')).toBe(false)
    expect(looksLikeSimpleDocsCommand('总结一下这个文档')).toBe(false)
  })

  it('enlarges a 16pt title to 18pt with zero model calls, even when disabled and shadowed', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('放大标题')
    expect(result?.execution.handled).toBe(true)
    expect(result?.execution.mutated).toBe(true)
    expect(result?.execution.output).toContain('16pt')
    expect(result?.execution.output).toContain('18pt')
    expect(headingSize(editor)).toBe(36)
  })

  it('answers directly instead of looping when the quick command has no matching title', () => {
    const editor = createEditor(false)
    const tool = createDecideSkill(deps(editor))
    const result = tool.executeQuickIntent('放大标题')
    expect(result?.execution.handled).toBeFalsy()
    expect(result?.execution.mutated).toBeFalsy()
    expect(result?.execution.output).toContain('没有修改任何内容')
  })

  it('toggles title bold without a model call', () => {
    const editor = createEditor()
    const tool = createDecideSkill(deps(editor))
    const bold = tool.executeQuickIntent('加粗标题')
    expect(bold?.execution.handled).toBe(true)
    expect(headingHasBold(editor)).toBe(true)
    const unbold = tool.executeQuickIntent('取消标题加粗')
    expect(unbold?.execution.handled).toBe(true)
    expect(headingHasBold(editor)).toBe(false)
  })
})

const CANDIDATES = [
  {
    id: 'docs.set-size',
    app: 'docs',
    label: '设置字号',
    when: '用户要求把标题或文字的字号放大、缩小一档，或指定字号',
    exec: 'ops',
    risk: 'write',
  },
] as unknown as SkillSpec[]

describe('one-shot LLM fallback route', () => {
  it('parses a known skill id and rejects none/unknown/malformed replies', () => {
    expect(parseQuickLlmChoice('{"skill":"docs.set-size"}', CANDIDATES)).toEqual({
      skillId: 'docs.set-size',
      label: '设置字号',
    })
    expect(parseQuickLlmChoice('```json\n{"skill":"docs.set-size"}\n```', CANDIDATES)).toEqual({
      skillId: 'docs.set-size',
      label: '设置字号',
    })
    expect(parseQuickLlmChoice('{"skill":"none"}', CANDIDATES)).toBeNull()
    expect(parseQuickLlmChoice('{"skill":"docs.unknown"}', CANDIDATES)).toBeNull()
    expect(parseQuickLlmChoice('not json', CANDIDATES)).toBeNull()
  })

  it('sends one tiny no-tool routing call and returns the chosen skill', async () => {
    let captured: { system: string; tools: unknown[]; messages: unknown[] } = {
      system: '',
      tools: [],
      messages: [],
    }
    const transport = {
      stream(request: { system: string; tools: unknown[]; messages: unknown[] }, callbacks: {
        onDelta: (text: string) => void
        onDone: () => void
        onToolCall: (call: unknown) => void
        onError: (error: string) => void
      }) {
        captured = request
        queueMicrotask(() => {
          callbacks.onDelta('{"skill":"docs.set-size"}')
          callbacks.onDone()
        })
        return { cancel: vi.fn() }
      },
    } as unknown as AgentTransport
    const choice = await routeQuickSkillsWithLlm({
      transport,
      intent: '把标题字调大一点',
      candidates: CANDIDATES,
    })
    expect(choice).toEqual({ skillId: 'docs.set-size', label: '设置字号' })
    expect(captured.tools).toEqual([])
    expect(captured.system).not.toContain('DOCX')
    expect(JSON.stringify(captured.messages)).toContain('docs.set-size')
  })

  it('times out and cancels instead of waiting for a slow fallback route', async () => {
    let cancelled = false
    const transport = {
      stream() {
        return {
          cancel: () => {
            cancelled = true
          },
        }
      },
    } as unknown as AgentTransport
    const choice = await routeQuickSkillsWithLlm({
      transport,
      intent: '把标题字调大一点',
      candidates: CANDIDATES,
      timeoutMs: 10,
    })
    expect(choice).toBeNull()
    expect(cancelled).toBe(true)
  })
})
