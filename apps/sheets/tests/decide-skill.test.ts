import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSkill, AgentToolCall } from '@easyoffice/agent-core'
import { withDecideTool } from '@easyoffice/agent-core'
import { resolveSheetsSkill } from '../src/renderer/macros/skill-params'

const hostMocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ ok: true, changed: 2 })),
  validate: vi.fn(() => [] as string[]),
}))
vi.mock('../src/renderer/macros/host', () => ({
  runSheetsMacro: hostMocks.run,
  validateSheetsMacro: hostMocks.validate,
}))
vi.mock('../src/renderer/macros/registry', () => ({ getSheetsMacroRuntime: () => ({}) }))

import {
  createSheetsDecideSkill,
  matchSheetsQuickIntent,
  type SheetsRouteResult,
} from '../src/renderer/macros/decide-skill'

const skillResult = (id: string): SheetsRouteResult => ({
  outcome: 'skill',
  reason: 'ok',
  skill: { id, label: id },
  confidence: 0.9,
  alternatives: [],
  latencyMs: 1,
})

describe('resolveSheetsSkill — quick skills', () => {
  it('uses the frozen selection as the range for text, number and alignment formats', () => {
    const selection = { a1: 'B2:C5', sheetId: 'sh1' }
    const text = resolveSheetsSkill('sheets.text.format', '加粗并改成红色', { selection })
    expect(text.ops[0]).toMatchObject({
      op: 'format_range',
      sheetId: 'sh1',
      range: 'B2:C5',
      format: { bold: true, fontColor: '#FF0000' },
    })
    const money = resolveSheetsSkill('sheets.number-format', '设为美元、两位小数', { selection })
    expect(money.ops[0]).toMatchObject({ format: { numberFormat: '[$$-409]#,##0.00' } })
    const pct = resolveSheetsSkill('sheets.number-format', '百分比', { selection })
    expect(pct.ops[0]).toMatchObject({ format: { numberFormat: '0.0%' } })
    const align = resolveSheetsSkill('sheets.alignment', '居中并自动换行', { selection })
    expect(align.ops[0]).toMatchObject({
      format: { horizontalAlign: 'center', wrapText: true },
    })
  })

  it('reads an explicit A1 range and asks when neither range nor selection exists', () => {
    const explicit = resolveSheetsSkill('sheets.alignment', '把A1:C1右对齐', {})
    expect(explicit.ops[0]).toMatchObject({ range: 'A1:C1', format: { horizontalAlign: 'right' } })
    const missing = resolveSheetsSkill('sheets.alignment', '居中', {})
    expect(missing.ops).toEqual([])
    expect(missing.needsInput?.[0]?.name).toBe('range')
  })

  it('uses the corrected format field names for header formatting', () => {
    const header = resolveSheetsSkill('sheets.header-format', '加粗、居中、灰色填充', {})
    expect(header.ops[0]).toMatchObject({
      range: '1:1',
      format: { bold: true, horizontalAlign: 'center', fillColor: '#F2F2F2' },
    })
  })

  it('does not add bold when the header request only asks for centering', () => {
    const centered = resolveSheetsSkill('sheets.header-format', '表头居中', {})
    const format = (centered.ops[0] as { format: Record<string, unknown> }).format
    expect(format).toMatchObject({ horizontalAlign: 'center' })
    expect(format).not.toHaveProperty('bold')
    expect(matchSheetsQuickIntent('表头居中')?.skillId).toBe('sheets.header-format')
  })

  it('parses find_replace with the frozen selection range', () => {
    const r = resolveSheetsSkill('sheets.find-replace', '把甲方改成乙方', {
      selection: { a1: 'A1:B10', sheetId: 's1' },
    })
    expect(r.ops[0]).toMatchObject({
      op: 'find_replace',
      sheetId: 's1',
      range: 'A1:B10',
      find: '甲方',
      replace: '乙方',
    })
  })
})

describe('Sheets decide skill', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  const deps = (
    route: (i: unknown) => Promise<SheetsRouteResult>,
    over: Record<string, unknown> = {},
  ) => ({
    enabled: () => true,
    decisionShadow: () => false,
    route: route as never,
    ...over,
  })

  it('shadow mode records the route with shadow:true but does not execute', async () => {
    const route = vi.fn(async () => skillResult('sheets.text.format'))
    const tool = createSheetsDecideSkill(
      deps(route, { decisionShadow: () => true }),
    )
    const out = await tool.executeIntent('把选中区域加粗')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('shadow')
    expect(route).toHaveBeenCalledWith({
      app: 'sheets',
      intent: '把选中区域加粗',
      context: { hasWorkbook: true },
      shadow: true,
    })
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('falls back after its route timeout and never runs the macro', async () => {
    const route = () => new Promise<SheetsRouteResult>(() => {})
    const tool = createSheetsDecideSkill(deps(route, { routeTimeoutMs: 15 }))
    const out = await tool.executeIntent('把选中区域加粗')
    expect(out.handled).toBeFalsy()
    expect(out.summary).toBe('fallback')
    expect(hostMocks.run).not.toHaveBeenCalled()
  })

  it('runs a deterministic quick skill with the frozen selection', async () => {
    const route = vi.fn(async () => skillResult('sheets.text.format'))
    const tool = createSheetsDecideSkill(
      deps(route, { selection: () => ({ a1: 'B2:C5', sheetId: 'sh1' }) }),
    )
    const out = await tool.executeIntent('加粗并改成红色')
    expect(out.handled).toBe(true)
    expect(out.mutated).toBe(true)
    expect(hostMocks.validate).toHaveBeenCalled()
    expect(hostMocks.run).toHaveBeenCalled()
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toMatchObject({
      op: 'format_range',
      sheetId: 'sh1',
      range: 'B2:C5',
      format: { bold: true, fontColor: '#FF0000' },
    })
  })

  it('withDecideTool exposes only a serializable decide definition and dispatches it locally', async () => {
    let enabled = true
    const baseCalls: string[] = []
    const base: AgentSkill = {
      id: 'base',
      systemPrompt: 'sys',
      tools: [{ name: 'propose_operations', description: 'd', inputSchema: {} }],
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
    const tool = createSheetsDecideSkill(deps(route))
    const composed = withDecideTool(base, () => tool, () => enabled)
    expect(composed.tools.map((t) => t.name)).toEqual(['propose_operations', 'decide'])
    expect(JSON.stringify(composed.tools)).not.toContain('executeTool')
    const call: AgentToolCall = { id: '1', name: 'decide', input: { intent: '把选中区域居中' } }
    const out = await composed.executeTool(call)
    expect(String(out.output)).toContain('未接管')
    expect(route).toHaveBeenCalledWith({
      app: 'sheets',
      intent: '把选中区域居中',
      context: { hasWorkbook: true },
    })
    expect(baseCalls).toEqual([])
    enabled = false
    expect(composed.tools.map((t) => t.name)).toEqual(['propose_operations'])
  })
})

describe('Sheets zero-model quick command', () => {
  beforeEach(() => {
    hostMocks.run.mockClear()
    hostMocks.validate.mockClear()
  })

  const deps = (
    route: (i: unknown) => Promise<SheetsRouteResult>,
    over: Record<string, unknown> = {},
  ) => ({
    enabled: () => true,
    decisionShadow: () => false,
    route: route as never,
    ...over,
  })

  it('matches whole-sentence sheet commands and leaves questions/compounds to the model', () => {
    expect(matchSheetsQuickIntent('冻结首行')).toEqual({
      skillId: 'sheets.freeze-header',
      label: '冻结首行',
    })
    expect(matchSheetsQuickIntent('加粗并改成红色')?.skillId).toBe('sheets.text.format')
    expect(matchSheetsQuickIntent('如何冻结首行？')).toBeNull()
    expect(matchSheetsQuickIntent('冻结首行并解释原因')).toBeNull()
    // still handled by the model route, not the zero-model layer
    expect(matchSheetsQuickIntent('让表头一直可见')).toBeNull()
    // number formats belong to the header row, not to "format the header" in general
    expect(matchSheetsQuickIntent('把表头改成日期格式')?.skillId).toBe('sheets.number-format')
    // ambiguous or partially-supported combinations stay on the model route
    expect(matchSheetsQuickIntent('把表头设成红色')).toBeNull()
    expect(matchSheetsQuickIntent('把表头颜色改成红色')).toBeNull()
    expect(matchSheetsQuickIntent('把红色改成蓝色')).toBeNull()
    expect(matchSheetsQuickIntent('把红色替换成蓝色')?.skillId).toBe('sheets.find-replace')
    expect(matchSheetsQuickIntent('加粗并居中')).toBeNull()
  })

  it('runs the real sheets macro in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => skillResult('sheets.freeze-header'))
    const tool = createSheetsDecideSkill(
      deps(route, {
        enabled: () => false,
        decisionShadow: () => true,
        selection: () => ({ a1: 'B2:C5', sheetId: 'sh1' }),
      }),
    )
    const quick = await tool.executeQuickIntent('加粗并改成红色')
    expect(quick?.command.skillId).toBe('sheets.text.format')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    expect(hostMocks.run).toHaveBeenCalledTimes(1)
    const macro = (hostMocks.run.mock.calls[0] as unknown[] | undefined)?.[0] as {
      steps: Array<{ ops: Array<Record<string, unknown>> }>
    }
    expect(macro.steps[0]?.ops[0]).toMatchObject({
      op: 'format_range',
      sheetId: 'sh1',
      range: 'B2:C5',
      format: { bold: true, fontColor: '#FF0000' },
    })
  })
})
