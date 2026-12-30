import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'

const hostMocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ ok: true, changed: 1 })),
  validate: vi.fn(() => [] as string[]),
}))
vi.mock('../src/renderer/macros/host', () => ({
  runMarkdownMacro: hostMocks.run,
  validateMarkdownMacro: hostMocks.validate,
}))

import {
  createMarkdownDecideSkill,
  matchMarkdownQuickIntent,
  type MdRouteResult,
} from '../src/renderer/macros/decide-skill'

const skillResult = (id: string): MdRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.9,
  alternatives: [],
  latencyMs: 1,
})

const deps = (route: (i: unknown) => Promise<MdRouteResult>, over: Record<string, unknown> = {}) => ({
  enabled: () => true,
  decisionShadow: () => false,
  route: route as never,
  deps: { getEditor: () => ({ state: { selection: { empty: false } } }) } as never,
  ...over,
})

describe('Markdown decide skill', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  it('shadow records the route with shadow:true and never executes', async () => {
    const route = vi.fn(async () => skillResult('markdown.quote'))
    const tool = createMarkdownDecideSkill(deps(route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('把选中的变成引用')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({ app: 'markdown', intent: '把选中的变成引用', context: { hasSelection: true }, shadow: true })
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('falls back after the route timeout and never runs a late route', async () => {
    const route = () => new Promise<MdRouteResult>(() => {})
    const tool = createMarkdownDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('把选中的变成引用')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('executes quote through the macro host when there is a selection', async () => {
    const route = vi.fn(async () => skillResult('markdown.quote'))
    const tool = createMarkdownDecideSkill(deps(route))
    const out = await tool.executeIntent('把选中的变成引用')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    expect(hostMocks.run).toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toMatchObject({ op: 'setBlockType', target: 'selection', type: 'blockquote' })
  })

  it('withDecideTool exposes a serializable definition and dispatches locally via call.input.intent', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'markdown',
      systemPrompt: 'sys',
      tools: [{ name: 'apply_ops', description: 'd', inputSchema: {} }],
      executeTool: async (call) => {
        baseCalls.push(call.name)
        return { output: 'base', summary: 'base' }
      },
    }
    const route = vi.fn(async () => ({
      outcome: 'fallback' as const,
      reason: 'none',
      skill: null,
      confidence: 0,
      alternatives: [],
      latencyMs: 0,
    }))
    const tool = createMarkdownDecideSkill(deps(route))
    const composed = withDecideTool(base, () => tool, () => enabled)
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops', 'decide'])
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const call: AgentToolCall = { id: '1', name: 'decide', input: { intent: '把选中的变成引用' } }
    const out = await composed.executeTool(call)
    expect(String(out.output)).toContain('未接管')
    expect(route).toHaveBeenCalledWith({ app: 'markdown', intent: '把选中的变成引用', context: { hasSelection: true } })
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops'])
  })
})

describe('Markdown zero-model quick command', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  it('matches a whole-sentence quote command and leaves questions/ambiguous wording to the model', () => {
    expect(matchMarkdownQuickIntent('把选中的变成引用')).toEqual({
      skillId: 'markdown.quote',
      label: '选中转引用',
    })
    expect(matchMarkdownQuickIntent('把选中的变成引用吗')).toBeNull()
    expect(matchMarkdownQuickIntent('把选中的变成引用并解释原因')).toBeNull()
    expect(matchMarkdownQuickIntent('请把它变成引用块')).toBeNull()
    expect(matchMarkdownQuickIntent('把选中的变成引用并加粗')).toBeNull()
    expect(matchMarkdownQuickIntent('把选中的变成引用，然后改颜色')).toBeNull()
  })

  it('runs the real markdown macro in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => skillResult('markdown.quote'))
    const tool = createMarkdownDecideSkill(
      deps(route, { enabled: () => false, decisionShadow: () => true }),
    )
    const quick = await tool.executeQuickIntent('把选中的变成引用')
    expect(quick?.command.skillId).toBe('markdown.quote')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toMatchObject({
      op: 'setBlockType',
      target: 'selection',
      type: 'blockquote',
    })
  })
})
