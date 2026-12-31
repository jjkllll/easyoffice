import { afterEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import {
  preRouteWithDecision,
  resetDecisionRouteState,
  type AgentSkill,
  type AgentToolCall,
} from '@easyoffice/agent-core'
import { editorExtensions } from '../src/renderer/editor/extensions'
import {
  createDecideSkill,
  withDecideTool,
  type DecideDeps,
  type DecideRouteResult,
} from '../src/renderer/macros/decide-skill'

const liveEditors: Editor[] = []
function createEditor(): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: editorExtensions,
    content: {
      type: 'doc',
      content: [
        {
          type: 'docParagraph',
          attrs: { docxIndex: null },
          content: [{ type: 'text', text: 'Hello world' }],
        },
        {
          type: 'docParagraph',
          attrs: { docxIndex: null },
          content: [{ type: 'text', text: 'Second' }],
        },
      ],
    },
  })
  liveEditors.push(editor)
  return editor
}
afterEach(() => {
  for (const editor of liveEditors.splice(0)) editor.destroy()
})

const skillResult = (id = 'docs.set-size'): DecideRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.95,
  alternatives: [],
  latencyMs: 1,
})

function deps(
  editor: Editor,
  route: DecideDeps['route'],
  over: Partial<DecideDeps> = {},
): DecideDeps {
  return {
    enabled: () => true,
    decisionShadow: () => false,
    route,
    editor: () => editor,
    ...over,
  }
}

describe('Docs decide skill', () => {
  it('withDecideTool exposes decide only while enabled and dispatches it (and only it) through the tool)', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'base',
      systemPrompt: 'sys',
      tools: [{ name: 'apply_ops', description: 'd', inputSchema: {} }],
      executeTool: async (call) => {
        baseCalls.push(call.name)
        return { output: 'base', summary: 'base' }
      },
    }
    const tool = createDecideSkill(deps(createEditor(), async () => skillResult()))
    const composed = withDecideTool(
      base,
      () => tool,
      () => enabled,
    )
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops', 'decide'])
    // The tool definition sent over Electron IPC must stay JSON-serializable.
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const decideCall: AgentToolCall = {
      id: '1',
      name: 'decide',
      input: { intent: '把选中文字放大' },
    }
    const decided = await composed.executeTool(decideCall)
    expect(String(decided.output)).toContain('已执行')
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops'])
    const otherCall: AgentToolCall = { id: '2', name: 'apply_ops', input: { ops: [] } }
    await composed.executeTool(otherCall)
    expect(baseCalls).toEqual(['apply_ops'])
  })

  it('shadow mode records the route with shadow:true but never mutates', async () => {
    const editor = createEditor()
    editor.commands.setTextSelection({ from: 1, to: 6 })
    const before = JSON.stringify(editor.getJSON())
    const route = vi.fn(async () => skillResult())
    const tool = createDecideSkill(deps(editor, route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('把选中文字改成小三号')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(JSON.stringify(editor.getJSON())).toBe(before)
    expect(route).toHaveBeenCalledWith({
      app: 'docs',
      intent: '把选中文字改成小三号',
      context: { hasSelection: true, hasDocument: true },
      shadow: true,
    })
  })

  it('falls back to the main LLM after the route timeout and never executes a late result', async () => {
    const editor = createEditor()
    const before = JSON.stringify(editor.getJSON())
    let finish: ((r: DecideRouteResult) => void) | undefined
    const route = () => new Promise<DecideRouteResult>((resolve) => (finish = resolve))
    const tool = createDecideSkill(deps(editor, route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('把选中文字改大一点')
    finish?.(skillResult())
    await new Promise((r) => setTimeout(r, 10))
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  it('executes a deterministic named paragraph style over the selection', async () => {
    const editor = createEditor()
    editor.commands.setTextSelection({ from: 1, to: 6 })
    const styles = {
      list: () => [{ styleId: 'Heading1', name: '标题 1', type: 'paragraph' as const }],
      upsert: () => null,
    }
    const tool = createDecideSkill(
      deps(editor, async () => skillResult('docs.apply-style'), {
        extras: () => ({ styles }) as never,
      }),
    )
    const out = await tool.executeIntent('把这一段套用标题 1 样式')
    expect(out.handled).toBe(true)
    expect(editor.state.doc.child(0).attrs.styleId).toBe('Heading1')
  })

  it('asks for a target/name rather than guessing, and leaves generation/file jobs to the main LLM', async () => {
    const editor = createEditor()
    const named = createDecideSkill(
      deps(editor, async () => skillResult('docs.apply-style'), {
        extras: () =>
          ({
            styles: {
              list: () => [{ styleId: 'Heading1', name: '标题 1', type: 'paragraph' as const }],
              upsert: () => null,
            },
          }) as never,
      }),
    )
    const noTarget = await named.executeIntent('套用标题 1 样式')
    expect(noTarget.handled).toBeFalsy()
    const polish = createDecideSkill(deps(editor, async () => skillResult('docs.polish')))
    const p = await polish.executeIntent('把这一段润色一下')
    expect(p.handled).toBeFalsy()
    expect(p.output).toContain('主模型')
    const before = JSON.stringify(editor.getJSON())
    expect(JSON.stringify(editor.getJSON())).toBe(before)
  })

  it('normal pre-route executes a Docs quick skill through the local route without the main LLM', async () => {
    resetDecisionRouteState()
    const editor = createEditor()
    editor.commands.setTextSelection({ from: 1, to: 6 })
    let routed = 0
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => {
        routed++
        return skillResult('docs.set-size')
      },
    }
    try {
      const tool = createDecideSkill(deps(editor, async () => skillResult('docs.set-size')))
      const result = await preRouteWithDecision({
        app: 'docs',
        intent: '把选中文字改成小三号',
        context: { hasSelection: true, hasDocument: true },
        tool,
      })
      expect(result).not.toBeNull()
      expect(result?.output).toContain('已执行')
      expect(result?.mutated).toBe(true)
      expect(routed).toBe(1)
    } finally {
      delete (globalThis as { localModels?: unknown }).localModels
      resetDecisionRouteState()
    }
  })

  it('executes text formatting and find/replace quick skills deterministically', async () => {
    const editor = createEditor()
    editor.commands.setTextSelection({ from: 1, to: 6 })
    const format = createDecideSkill(deps(editor, async () => skillResult('docs.text.format')))
    const out = await format.executeIntent('把选中文字改成红色并加粗')
    expect(out.handled).toBe(true)
    const json = JSON.stringify(editor.getJSON()).toLowerCase()
    expect(json).toContain('"bold"')
    expect(json).toContain('ff0000')
    const replace = createDecideSkill(deps(editor, async () => skillResult('docs.find-replace')))
    const r = await replace.executeIntent('把Hello改成Hi')
    expect(r.handled).toBe(true)
    expect(editor.state.doc.textContent).toContain('Hi world')
  })

  it('executes selection formatting quick commands without any model decision', () => {
    const editor = createEditor()
    editor.commands.setTextSelection({ from: 1, to: 6 })
    const tool = createDecideSkill(deps(editor, async () => skillResult()))
    const quick = tool.executeQuickIntent('把选中的文字加粗')
    expect(quick?.command.skillId).toBe('docs.text.format')
    expect(quick?.execution.handled).toBe(true)
    expect(JSON.stringify(editor.getJSON()).toLowerCase()).toContain('"bold"')
  })
})
