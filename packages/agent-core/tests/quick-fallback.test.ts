import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hasMultipleActions,
  looksLikeSimpleCommand,
  parseQuickLlmChoice,
  preRouteEditorTurn,
  preRouteQuickAllowed,
  preRouteWithLlmFallback,
  type AgentTransport,
  type DecisionRouteResult,
  type DecisionSkillTool,
  type QuickRouteCandidate,
} from '../src'

afterEach(() => {
  delete (globalThis as { localModels?: unknown }).localModels
})

function transportWith(text: string): AgentTransport {
  return {
    stream(_request, callbacks) {
      queueMicrotask(() => {
        callbacks.onDelta(text)
        callbacks.onDone()
      })
      return { cancel: () => {} }
    },
  }
}

const CANDIDATES: QuickRouteCandidate[] = [
  {
    id: 'sheets.freeze-header',
    label: '冻结首行',
    when: '用户要求冻结表头/首行，方便滚动查看',
  },
]

function makeTool(order: string[]) {
  const executeIntent = vi.fn(
    async (_intent: string, routed: { skill: { id: string; label: string } | null }) => {
      order.push('execute')
      return { output: `executed:${routed.skill?.id}`, summary: '冻结首行', handled: true, mutated: true }
    },
  )
  return { tool: { executeIntent } as DecisionSkillTool, executeIntent }
}

describe('shared quick fallback', () => {
  it('recognises short operation-like commands across the editors', () => {
    for (const text of [
      '放大标题',
      '冻结首行表头',
      '删除第 3 页',
      '把正文改成红色',
      '这张图片顺时针旋转 90 度',
      '把选中的文字变成引用',
      '把第 3 页移动到最前',
    ]) {
      expect(looksLikeSimpleCommand(text), text).toBe(true)
    }
    for (const text of [
      '解释一下为什么要冻结表头',
      '把标题放大后把正文改成红色',
      '你好',
    ]) {
      expect(looksLikeSimpleCommand(text), text).toBe(false)
    }
  })

  it('parses only candidate ids and rejects none/unknown/malformed', () => {
    expect(parseQuickLlmChoice('{"skill":"sheets.freeze-header"}', CANDIDATES)).toEqual({
      skillId: 'sheets.freeze-header',
      label: '冻结首行',
    })
    expect(parseQuickLlmChoice('{"skill":"none"}', CANDIDATES)).toBeNull()
    expect(parseQuickLlmChoice('{"skill":"pdf.rotate-all"}', CANDIDATES)).toBeNull()
    expect(parseQuickLlmChoice('plain text', CANDIDATES)).toBeNull()
    expect(
      parseQuickLlmChoice('{"skill":"sheets.freeze-header","params":{"bold":false}}', CANDIDATES),
    ).toEqual({
      skillId: 'sheets.freeze-header',
      label: '冻结首行',
      params: { bold: false },
    })
  })

  it('routes once through the LLM, executes the chosen skill, and snapshots before mutation', async () => {
    const order: string[] = []
    const { tool, executeIntent } = makeTool(order)
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行表头',
      context: { hasWorkbook: true },
      tool,
      enabled: true,
      transport: transportWith('{"skill":"sheets.freeze-header"}'),
      candidates: CANDIDATES,
      captureSnapshot: () => {
        order.push('snapshot')
        return { doc: 'before' }
      },
    })
    expect(order).toEqual(['snapshot', 'execute'])
    expect(executeIntent).toHaveBeenCalledTimes(1)
    expect(executeIntent.mock.calls[0]?.[1]).toMatchObject({
      outcome: 'skill',
      skill: { id: 'sheets.freeze-header', label: '冻结首行' },
    })
    expect(outcome.decisionUnavailable).toBe(false)
    expect(outcome.result).toMatchObject({
      output: 'executed:sheets.freeze-header',
      mutated: true,
      snapshotBefore: { doc: 'before' },
    })
  })

  it('passes validated LLM params to the deterministic executor', async () => {
    const executeIntent = vi.fn(async (_intent: string, routed: { params?: Record<string, unknown> }) => ({
      output: 'done',
      handled: true,
      mutated: true,
      ...(routed.params ? { params: routed.params } : {}),
    }))
    const outcomes = await preRouteWithLlmFallback({
      app: 'docs',
      intent: '把选中的文字取消加粗',
      tool: { executeIntent },
      enabled: true,
      transport: transportWith('{"skill":"docs.text.format","params":{"bold":false}}'),
      candidates: [
        {
          id: 'docs.text.format',
          label: '设置文字样式',
          when: 'format text',
          params: '{"bold"?: boolean}',
        },
      ],
    })
    expect(outcomes.result).toMatchObject({ output: 'done', mutated: true })
    expect(executeIntent).toHaveBeenCalledWith(
      '把选中的文字取消加粗',
      expect.objectContaining({
        skill: { id: 'docs.text.format', label: '设置文字样式' },
        params: { bold: false },
      }),
    )
  })

  it('marks the run decision-unavailable when the one-shot route fails for a simple command', async () => {
    const order: string[] = []
    const { tool, executeIntent } = makeTool(order)
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行表头',
      tool,
      enabled: true,
      transport: transportWith('{"skill":"none"}'),
      candidates: CANDIDATES,
    })
    expect(outcome.result).toBeNull()
    expect(outcome.decisionUnavailable).toBe(true)
    expect(executeIntent).not.toHaveBeenCalled()
  })

  it('falls back to the main model when the chosen quick skill could not execute', async () => {
    const executeIntent = vi.fn(async () => ({
      output: '还缺参数',
      summary: 'needs input',
      handled: false,
    }))
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行表头',
      tool: { executeIntent } as DecisionSkillTool,
      enabled: true,
      transport: transportWith('{"skill":"sheets.freeze-header"}'),
      candidates: CANDIDATES,
    })
    expect(executeIntent).toHaveBeenCalledTimes(1)
    expect(outcome.result).toBeNull()
    expect(outcome.decisionUnavailable).toBe(true)
  })

  it('does not call the LLM router for explanatory requests', async () => {
    const order: string[] = []
    const { tool } = makeTool(order)
    const stream = vi.fn()
    const transport: AgentTransport = {
      stream: (request, callbacks) => {
        stream(request, callbacks)
        return { cancel: () => {} }
      },
    }
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '解释一下为什么要冻结表头',
      tool,
      enabled: true,
      transport,
      candidates: CANDIDATES,
    })
    expect(stream).not.toHaveBeenCalled()
    expect(outcome.result).toBeNull()
    expect(outcome.decisionUnavailable).toBe(false)
  })

  it('flags multi-action sentences for the main model while keeping single actions eligible', () => {
    expect(hasMultipleActions('冻结首行')).toBe(false)
    expect(hasMultipleActions('合并单元格')).toBe(false)
    expect(hasMultipleActions('冻结首行并改成红色')).toBe(true)
    expect(hasMultipleActions('把标题放大，然后改成红色')).toBe(true)
    expect(hasMultipleActions('加粗、居中')).toBe(true)
  })

  it('honours the documented shadow mode for the deterministic quick gate', () => {
    expect(preRouteQuickAllowed({})).toBe(true)
    expect(preRouteQuickAllowed({ shadow: false })).toBe(true)
    expect(preRouteQuickAllowed({ shadow: true })).toBe(false)
    expect(preRouteQuickAllowed({ shadow: false, images: 1 })).toBe(false)
  })

  it('runs the quick command without routing when shadow is off', async () => {
    const executeQuickIntent = vi.fn(async (_intent: string, beforeExecute?: () => void) => {
      beforeExecute?.()
      return { execution: { output: 'done', summary: 'done', handled: true, mutated: true } }
    })
    const executeIntent = vi.fn()
    const route = vi.fn()
    const outcome = await preRouteEditorTurn({
      app: 'sheets',
      intent: '冻结首行',
      tool: { executeIntent, executeQuickIntent },
      quickAllowed: true,
      routeAllowed: true,
      enabled: false,
      bridge: { route: route as never },
      captureSnapshot: () => ({ doc: 'before' }),
    })
    expect(outcome.result).toMatchObject({
      output: 'done',
      mutated: true,
      snapshotBefore: { doc: 'before' },
    })
    expect(outcome.decisionUnavailable).toBe(false)
    expect(route).not.toHaveBeenCalled()
    expect(executeIntent).not.toHaveBeenCalled()
  })

  it('shadow mode records the route and never runs the quick command', async () => {
    const executeQuickIntent = vi.fn(async (_intent: string, beforeExecute?: () => void) => {
      beforeExecute?.()
      return { execution: { output: 'done', handled: true, mutated: true } }
    })
    const executeIntent = vi.fn()
    const route = vi.fn(
      async (): Promise<DecisionRouteResult> => ({
        outcome: 'fallback',
        reason: 'none',
        skill: null,
        confidence: 0,
        alternatives: [],
        latencyMs: 0,
      }),
    )
    const outcome = await preRouteEditorTurn({
      app: 'sheets',
      intent: '冻结首行',
      tool: { executeIntent, executeQuickIntent },
      quickAllowed: true,
      routeAllowed: true,
      enabled: true,
      shadow: true,
      bridge: { decisionReady: async () => true, route },
    })
    expect(outcome.result).toBeNull()
    expect(executeQuickIntent).not.toHaveBeenCalled()
    expect(executeIntent).not.toHaveBeenCalled()
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ shadow: true }))
  })

  it('never lets a one-skill router execute a compound request', async () => {
    const executeIntent = vi.fn(async () => ({ output: 'ran', handled: true, mutated: true }))
    const route = vi.fn(
      async (): Promise<DecisionRouteResult> => ({
        outcome: 'skill',
        reason: 'ok',
        skill: { id: 'sheets.freeze-header', label: '冻结首行' },
        confidence: 0.95,
        alternatives: [],
        latencyMs: 1,
      }),
    )
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行并改成红色',
      tool: { executeIntent },
      enabled: true,
      transport: transportWith('{"skill":"sheets.freeze-header"}'),
      candidates: CANDIDATES,
      bridge: { decisionReady: async () => true, route },
    })
    expect(route).toHaveBeenCalledTimes(1)
    expect(executeIntent).not.toHaveBeenCalled()
    expect(outcome.result).toBeNull()
  })

  it('hedges local decision against the LLM route and executes only once', async () => {
    const executeIntent = vi.fn(async (_intent: string, routed: { reason: string }) => {
      return {
        output: 'executed',
        summary: 'done',
        handled: true,
        mutated: true,
        reason: routed.reason,
      }
    })
    const route = vi.fn(async (): Promise<DecisionRouteResult> => {
      await new Promise((resolve) => setTimeout(resolve, 80))
      return {
        outcome: 'skill',
        reason: 'local',
        skill: { id: 'sheets.freeze-header', label: '冻结首行' },
        confidence: 0.95,
        alternatives: [],
        latencyMs: 80,
      }
    })
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行表头',
      tool: { executeIntent },
      enabled: true,
      transport: transportWith('{"skill":"sheets.freeze-header"}'),
      candidates: CANDIDATES,
      bridge: { decisionReady: async () => true, route },
      hedgeMs: 20,
      timeoutMs: 1_000,
    })
    expect(outcome.result).toMatchObject({ output: 'executed' })
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(executeIntent).toHaveBeenCalledTimes(1)
    expect(executeIntent.mock.calls[0]?.[1]).toMatchObject({ reason: 'llm-router' })
  })

  it('lets a fast local route win before the hedge starts the LLM', async () => {
    const order: string[] = []
    const { tool, executeIntent } = makeTool(order)
    const stream = vi.fn()
    const transport: AgentTransport = {
      stream: (request, callbacks) => {
        stream(request, callbacks)
        return { cancel: () => {} }
      },
    }
    const route = vi.fn(
      async (): Promise<DecisionRouteResult> => ({
        outcome: 'skill',
        reason: 'local',
        skill: { id: 'sheets.freeze-header', label: '冻结首行' },
        confidence: 0.95,
        alternatives: [],
        latencyMs: 1,
      }),
    )
    const outcome = await preRouteWithLlmFallback({
      app: 'sheets',
      intent: '冻结首行表头',
      tool,
      enabled: true,
      transport,
      candidates: CANDIDATES,
      bridge: { decisionReady: async () => true, route },
      hedgeMs: 50,
      timeoutMs: 1_000,
    })
    expect(outcome.result).toMatchObject({ output: 'executed:sheets.freeze-header' })
    expect(executeIntent).toHaveBeenCalledTimes(1)
    expect(stream).not.toHaveBeenCalled()
  })
})
