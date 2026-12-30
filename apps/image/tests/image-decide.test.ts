import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'
import {
  createImageDecideSkill,
  matchImageQuickIntent,
  type ImageRouteResult,
} from '../src/renderer/src/ai/decide-skill'

const hostMocks = vi.hoisted(() => ({
  rotate: vi.fn(async () => '旋转 90°'),
  autoEnhance: vi.fn(async () => '自动增强'),
}))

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
  host: { rotate: hostMocks.rotate, autoEnhance: hostMocks.autoEnhance } as never,
  ...over,
})

describe('Image decide skill', () => {
  beforeEach(() => {
    hostMocks.rotate.mockClear()
    hostMocks.autoEnhance.mockClear()
  })

  it('shadow records the route with shadow:true and never executes', async () => {
    const route = vi.fn(async () => skillResult('image.rotate-enhance'))
    const tool = createImageDecideSkill(deps(route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('顺时针旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({ app: 'image', intent: '顺时针旋转90度', context: { hasImage: true }, shadow: true })
    expect(hostMocks.rotate).not.toHaveBeenCalled()
    expect(hostMocks.autoEnhance).not.toHaveBeenCalled()
  })

  it('falls back after the route timeout and never runs a late route', async () => {
    const route = () => new Promise<ImageRouteResult>(() => {})
    const tool = createImageDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('顺时针旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.rotate).not.toHaveBeenCalled()
  })

  it('executes rotate + enhance through the image host', async () => {
    const route = vi.fn(async () => skillResult('image.rotate-enhance'))
    const tool = createImageDecideSkill(deps(route))
    const out = await tool.executeIntent('顺时针旋转90度并自动增强')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    expect(hostMocks.rotate).toHaveBeenCalledWith(90)
    expect(hostMocks.autoEnhance).toHaveBeenCalledTimes(1)
    expect(out.output).toContain('已执行')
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

describe('Image zero-model quick command', () => {
  beforeEach(() => {
    hostMocks.rotate.mockClear()
    hostMocks.autoEnhance.mockClear()
  })

  it('matches a whole-sentence rotation command and leaves questions/compounds to the model', () => {
    expect(matchImageQuickIntent('顺时针旋转90度')).toEqual({
      skillId: 'image.rotate-enhance',
      label: '旋转图片',
    })
    expect(matchImageQuickIntent('顺时针旋转90度并自动增强')).toEqual({
      skillId: 'image.rotate-enhance',
      label: '旋转并自动增强',
    })
    expect(matchImageQuickIntent('顺时针旋转90度并告诉我效果')).toBeNull()
    expect(matchImageQuickIntent('如何旋转图片90度？')).toBeNull()
    expect(matchImageQuickIntent('旋转图片')).toBeNull()
  })

  it('runs the real image host in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => skillResult('image.rotate-enhance'))
    const tool = createImageDecideSkill(
      deps(route, { enabled: () => false, decisionShadow: () => true }),
    )
    const quick = await tool.executeQuickIntent('顺时针旋转90度并自动增强')
    expect(quick?.command.skillId).toBe('image.rotate-enhance')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    expect(hostMocks.rotate).toHaveBeenCalledWith(90)
    expect(hostMocks.autoEnhance).toHaveBeenCalledTimes(1)
  })
})
