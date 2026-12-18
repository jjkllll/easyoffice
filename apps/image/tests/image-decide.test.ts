import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'

const hostMocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ ok: true, changed: 1 })),
  validate: vi.fn(() => [] as string[]),
}))
vi.mock('../src/renderer/src/macros/host', () => ({
  runImageMacro: hostMocks.run,
  validateImageMacro: hostMocks.validate,
}))

import { createImageDecideSkill, type ImageRouteResult } from '../src/renderer/src/macros/decide-skill'

const skillResult = (id: string): ImageRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.9,
  alternatives: [],
  latencyMs: 1,
})

const deps = (route: (i: unknown) => Promise<ImageRouteResult>, over: Record<string, unknown> = {}) => ({
  enabled: () => true,
  decisionShadow: () => false,
  route: route as never,
  host: {} as never,
  ...over,
})

describe('Image decide skill', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  it('shadow records the route with shadow:true and never executes', async () => {
    const route = vi.fn(async () => skillResult('image.rotate-enhance'))
    const tool = createImageDecideSkill(deps(route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('顺时针旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({ app: 'image', intent: '顺时针旋转90度', context: { hasImage: true }, shadow: true })
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('falls back after the route timeout and never runs a late route', async () => {
    const route = () => new Promise<ImageRouteResult>(() => {})
    const tool = createImageDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('顺时针旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('executes rotate + enhance through the macro host', async () => {
    const route = vi.fn(async () => skillResult('image.rotate-enhance'))
    const tool = createImageDecideSkill(deps(route))
    const out = await tool.executeIntent('顺时针旋转90度并自动增强')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops).toEqual([{ op: 'rotate', degrees: 90 }, { op: 'autoEnhance' }])
  })

  it('withDecideTool exposes a serializable definition and dispatches locally via call.input.intent', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'image',
      systemPrompt: 'sys',
      tools: [{ name: 'photo_adjust', description: 'd', inputSchema: {} }],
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
    const tool = createImageDecideSkill(deps(route))
    const composed = withDecideTool(base, () => tool, () => enabled)
    expect(composed.tools.map((t) => t.name)).toEqual(['photo_adjust', 'decide'])
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const call: AgentToolCall = { id: '1', name: 'decide', input: { intent: '旋转90度' } }
    const out = await composed.executeTool(call)
    expect(String(out.output)).toContain('未接管')
    expect(route).toHaveBeenCalledWith({ app: 'image', intent: '旋转90度', context: { hasImage: true } })
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['photo_adjust'])
  })
})