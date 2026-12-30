import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'
import { resolvePdfSkill } from '../src/renderer/macros/skill-params'

const hostMocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ ok: true, changed: 1 })),
  validate: vi.fn(() => [] as string[]),
}))
vi.mock('../src/renderer/macros/host', () => ({
  runPdfMacro: hostMocks.run,
  validatePdfMacro: hostMocks.validate,
}))
vi.mock('../src/renderer/macros/registry', () => ({ getPdfMacroRuntime: () => ({}) }))

import {
  createPdfDecideSkill,
  matchPdfQuickIntent,
  type PdfRouteResult,
} from '../src/renderer/macros/decide-skill'

const skillResult = (id: string): PdfRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.95,
  alternatives: [],
  latencyMs: 1,
})

describe('resolvePdfSkill', () => {
  it('turns all-page and explicit-page/range rotations into 0-based page ops', () => {
    expect(resolvePdfSkill('pdf.rotate-all', '把全部页面顺时针旋转 90 度', { pageCount: 3 }).ops).toEqual([
      { op: 'rotatePages', pages: [0, 1, 2], dir: 90 },
    ])
    expect(resolvePdfSkill('pdf.rotate-pages', '把第1-3页旋转180度', { pageCount: 4 }).ops).toEqual([
      { op: 'rotatePages', pages: [0, 1, 2], dir: 180 },
    ])
    expect(resolvePdfSkill('pdf.rotate-pages', '顺时针旋转当前页', { currentPage: 2, pageCount: 4 }).ops).toEqual([
      { op: 'rotatePages', pages: [1], dir: 90 },
    ])
  })

  it('deletes explicit pages without needing a rotation direction, and asks when missing', () => {
    expect(resolvePdfSkill('pdf.delete-pages', '删除第2页和第4页', { pageCount: 5 }).ops).toEqual([
      { op: 'deletePage', pageIndex: 1 },
      { op: 'deletePage', pageIndex: 3 },
    ])
    expect(resolvePdfSkill('pdf.delete-pages', '删除第1、3页', { pageCount: 5 }).ops).toEqual([
      { op: 'deletePage', pageIndex: 0 },
      { op: 'deletePage', pageIndex: 2 },
    ])
    expect(resolvePdfSkill('pdf.rotate-pages', 'rotate pages 2-4 90 degrees', { pageCount: 5 }).ops).toEqual([
      { op: 'rotatePages', pages: [1, 2, 3], dir: 90 },
    ])
    expect(resolvePdfSkill('pdf.delete-pages', '删除一些页面', { pageCount: 5 }).needsInput?.[0]?.name).toBe('pages')
    expect(resolvePdfSkill('pdf.delete-pages', '删除第9页', { pageCount: 5 }).needsInput?.[0]?.name).toBe('pages')
    expect(resolvePdfSkill('pdf.rotate-all', '旋转所有页面', { pageCount: 2 }).needsInput?.[0]?.name).toBe('direction')
  })
})

describe('PDF decide skill', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })
  const deps = (
    route: (i: unknown) => Promise<PdfRouteResult>,
    over: Record<string, unknown> = {},
  ) => ({
    enabled: () => true,
    decisionShadow: () => false,
    currentPage: () => 2,
    pageCount: () => 3,
    route: route as never,
    ...over,
  })

  it('shadow mode records the route with shadow:true and does not execute', async () => {
    const route = vi.fn(async () => skillResult('pdf.rotate-all'))
    const tool = createPdfDecideSkill(deps(route, { decisionShadow: () => true }))
    const out = await tool.executeIntent('把所有页面旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({
      app: 'pdf',
      intent: '把所有页面旋转90度',
      context: { hasPdf: true },
      shadow: true,
    })
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('falls back after the route timeout and never runs a late route', async () => {
    const route = () => new Promise<PdfRouteResult>(() => {})
    const tool = createPdfDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('把所有页面旋转90度')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('executes rotate-pages through the macro host', async () => {
    const route = vi.fn(async () => skillResult('pdf.rotate-pages'))
    const tool = createPdfDecideSkill(deps(route))
    const out = await tool.executeIntent('把第1-2页旋转90度')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    expect(hostMocks.run).toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toEqual({ op: 'rotatePages', pages: [0, 1], dir: 90 })
  })

  it('uses call.input.intent, and withDecideTool only exposes a serializable definition', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'pdf',
      systemPrompt: 'sys',
      tools: [{ name: 'read_pages', description: 'd', inputSchema: {} }],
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
    const tool = createPdfDecideSkill(deps(route))
    const composed = withDecideTool(base, () => tool, () => enabled)
    expect(composed.tools.map((t) => t.name)).toEqual(['read_pages', 'decide'])
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const call: AgentToolCall = { id: '1', name: 'decide', input: { intent: '旋转所有页面' } }
    const out = await composed.executeTool(call)
    expect(String(out.output)).toContain('未接管')
    expect(route).toHaveBeenCalledWith({ app: 'pdf', intent: '旋转所有页面', context: { hasPdf: true } })
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['read_pages'])
  })
})

describe('PDF zero-model quick command', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  const deps = (
    route: (i: unknown) => Promise<PdfRouteResult>,
    over: Record<string, unknown> = {},
  ) => ({
    enabled: () => true,
    decisionShadow: () => false,
    currentPage: () => 2,
    pageCount: () => 3,
    route: route as never,
    ...over,
  })

  it('matches whole-sentence page commands and leaves questions/compounds to the model', () => {
    expect(matchPdfQuickIntent('把所有页面旋转90度')).toEqual({
      skillId: 'pdf.rotate-all',
      label: '旋转所有页面',
    })
    expect(matchPdfQuickIntent('把第2页旋转90度')?.skillId).toBe('pdf.rotate-pages')
    expect(matchPdfQuickIntent('删除第2页')?.skillId).toBe('pdf.delete-pages')
    expect(matchPdfQuickIntent('如何把所有页面旋转90度？')).toBeNull()
    expect(matchPdfQuickIntent('把所有页面旋转90度并解释原因')).toBeNull()
    expect(matchPdfQuickIntent('把 PDF 转成 Word')).toBeNull()
    expect(matchPdfQuickIntent('把 PDF 转为图片')).toBeNull()
  })

  it('runs the real pdf macro in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => skillResult('pdf.rotate-all'))
    const tool = createPdfDecideSkill(
      deps(route, { enabled: () => false, decisionShadow: () => true }),
    )
    const quick = await tool.executeQuickIntent('把所有页面旋转90度')
    expect(quick?.command.skillId).toBe('pdf.rotate-all')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toEqual({ op: 'rotatePages', pages: [0, 1, 2], dir: 90 })
  })
})
