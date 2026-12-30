import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'

const hostMocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ ok: true, changed: 2 })),
  validate: vi.fn(() => [] as string[]),
}))
vi.mock('../src/renderer/macros/host', () => ({
  runHtmlMacro: hostMocks.run,
  validateHtmlMacro: hostMocks.validate,
}))

import {
  createHtmlDecideSkill,
  matchHtmlQuickIntent,
  type HtmlRouteResult,
} from '../src/renderer/macros/decide-skill'

const skillResult = (id: string): HtmlRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.9,
  alternatives: [],
  latencyMs: 1,
})

const deps = (route: (i: unknown) => Promise<HtmlRouteResult>, over: Record<string, unknown> = {}) => ({
  enabled: () => true,
  decisionShadow: () => false,
  route: route as never,
  deps: {} as never,
  ...over,
})

describe('HTML decide skill', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  it('shadow records the route with shadow:true and never executes', async () => {
    const route = vi.fn(async () => skillResult('html.replace-text'))
    const tool = createHtmlDecideSkill(deps(route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('把甲换成乙')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({ app: 'html', intent: '把甲换成乙', context: {}, shadow: true })
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('falls back after the route timeout and never runs a late route', async () => {
    const route = () => new Promise<HtmlRouteResult>(() => {})
    const tool = createHtmlDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('把甲换成乙')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('executes replace-text through the macro host', async () => {
    const route = vi.fn(async () => skillResult('html.replace-text'))
    const tool = createHtmlDecideSkill(deps(route))
    const out = await tool.executeIntent('把甲换成乙')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    expect(hostMocks.run).toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toEqual({ op: 'str_replace', old: '甲', new: '乙', replace_all: true })
  })

  it('withDecideTool exposes a serializable definition and dispatches locally via call.input.intent', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'html',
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
    const tool = createHtmlDecideSkill(deps(route))
    const composed = withDecideTool(base, () => tool, () => enabled)
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops', 'decide'])
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const call: AgentToolCall = { id: '1', name: 'decide', input: { intent: '把甲换成乙' } }
    const out = await composed.executeTool(call)
    expect(String(out.output)).toContain('未接管')
    expect(route).toHaveBeenCalledWith({ app: 'html', intent: '把甲换成乙', context: {} })
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['apply_ops'])
  })
})

describe('HTML zero-model quick command', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  it('matches a whole-sentence replace command and leaves questions/explanations to the model', () => {
    expect(matchHtmlQuickIntent('把 alpha 替换成 gamma')).toEqual({
      skillId: 'html.replace-text',
      label: '批量替换文案',
    })
    expect(matchHtmlQuickIntent('如何把 alpha 替换成 gamma？')).toBeNull()
    expect(matchHtmlQuickIntent('请解释后把 alpha 替换成 gamma')).toBeNull()
    expect(matchHtmlQuickIntent('整理网页文案')).toBeNull()
    expect(matchHtmlQuickIntent('把 alpha 替换成什么')).toBeNull()
    expect(matchHtmlQuickIntent('把 alpha 替换成 gamma 并保存')).toBeNull()
    expect(matchHtmlQuickIntent('把 alpha 替换成 gamma 后保存')).toBeNull()
    expect(matchHtmlQuickIntent('把 alpha 换成 beta，把 gamma 换成 delta')).toBeNull()
  })

  it('runs the real html macro in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => skillResult('html.replace-text'))
    const tool = createHtmlDecideSkill(
      deps(route, { enabled: () => false, decisionShadow: () => true }),
    )
    const quick = await tool.executeQuickIntent('把 alpha 替换成 gamma')
    expect(quick?.command.skillId).toBe('html.replace-text')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toEqual({
      op: 'str_replace',
      old: 'alpha',
      new: 'gamma',
      replace_all: true,
    })
  })
})
