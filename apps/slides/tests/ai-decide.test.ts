import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecisionRouteResult } from '@easyoffice/agent-core'
import {
  preRouteEditorTurn,
  resetDecisionRouteState,
  runtimePreamble,
} from '@easyoffice/agent-core'
import { aiLangDirective } from '../src/renderer/i18n/locale'
import type { RenderSlide, ShapeRenderNode } from '@easyoffice/pptx-render'
import { createSlidesSkill, type DeckAccess } from '../src/renderer/ai/slides-skill'
import {
  executeSlidesIntent,
  matchSlidesQuickIntent,
} from '../src/renderer/ai/slides-decide'
import { runLayoutScript } from '../src/renderer/ai/layout-script'

const node = (id: string, text: string, x: number, y: number, w = 200, h = 80) =>
  ({
    id,
    sourceId: id,
    type: 'shape',
    box: { x, y, w, h, rotationDeg: 0 },
    fill: { kind: 'none' },
    text: {
      lines: [
        {
          runs: [
            {
              text,
              fontSizePx: 24,
              color: '#000000',
              bold: false,
              italic: false,
              underline: false,
            },
          ],
        },
      ],
    },
  }) as unknown as ShapeRenderNode

const slide = (): RenderSlide =>
  ({
    widthPx: 1280,
    heightPx: 720,
    scale: 1,
    nodes: [node('a', 'Title', 60, 60), node('b', 'Point', 60, 200)],
  }) as unknown as RenderSlide

const blankSlide = (): RenderSlide =>
  ({ widthPx: 1280, heightPx: 720, scale: 1, nodes: [] }) as unknown as RenderSlide

const access = (slides: RenderSlide[] = [slide()], decisionEnabled = true): DeckAccess =>
  ({
    getSlides: () => slides,
    getCurrent: () => 0,
    getSelectedIds: () => [],
    applySlide: () => {},
    applyDeck: () => {},
    fitWidthPx: 1280,
    decisionEnabled: () => decisionEnabled,
  }) as unknown as DeckAccess

const routed = (id: string, label: string): DecisionRouteResult => ({
  outcome: 'skill',
  reason: 'test',
  skill: { id, label },
  confidence: 0.9,
  alternatives: [],
  latencyMs: 1,
})

const elements = [
  { id: 'a', type: 'shape', text: 'Title', x: 60, y: 60, w: 200, h: 80, rotation: 0 },
  { id: 'b', type: 'shape', text: 'Point', x: 60, y: 200, w: 200, h: 80, rotation: 0 },
]

describe('slides prompt and decision route', () => {
  afterEach(() => {
    delete (globalThis as { localModels?: unknown }).localModels
    delete (globalThis as { window?: unknown }).window
  })

  it('keeps the assembled system prompt within 3k, all tools present and tool JSON within budget', () => {
    const skill = createSlidesSkill(access())
    const assembled =
      skill.systemPrompt.length + runtimePreamble().length + aiLangDirective().length
    expect(assembled).toBeLessThanOrEqual(3000)
    expect(JSON.stringify(skill.tools).length).toBeLessThanOrEqual(18000)
    const names = skill.tools.map((t) => t.name)
    expect(names).not.toContain('decide')
    expect(names).toHaveLength(20)
    for (const name of names) expect(skill.systemPrompt).toContain(name)
  })

  it('loads the workflow guides on demand and rejects unknown guide names', async () => {
    const skill = createSlidesSkill(access())
    const loaded = await skill.executeTool({
      id: 'g',
      name: 'load_guide',
      input: { guides: ['create', 'edit_script', 'media', 'print_style', 'data'] },
    })
    expect(loaded.output).toContain('# Create workflow')
    expect(loaded.output).toContain('# Slide edit script guide')
    expect(loaded.output).toContain('# Media guide')
    expect(loaded.output).toContain('# Print, replace and style templates')
    expect(loaded.output).toContain('# Data and chart design guide')
    const bad = await skill.executeTool({
      id: 'g2',
      name: 'load_guide',
      input: { guides: ['nope'] },
    })
    expect(bad.isError).toBe(true)
  })

  it('keeps every migrated rule anchor reachable across the prompt chain', async () => {
    const skill = createSlidesSkill(access())
    const guides = await skill.executeTool({
      id: 'gall',
      name: 'load_guide',
      input: {
        guides: [
          'text',
          'element',
          'insert',
          'table',
          'slide',
          'deck',
          'create',
          'edit_script',
          'media',
          'print_style',
          'data',
        ],
      },
    })
    const hay = [
      skill.systemPrompt,
      JSON.stringify(skill.tools),
      skill.buildContext?.() ?? '',
      guides.output,
    ].join('\n')
    for (const anchor of [
      'ask_clarification',
      'generate_deck',
      'regenerate_slide',
      'execute_slide_script',
      'apply_ops',
      'edit_chart',
      'insert_web_image',
      'replace_image',
      'image_search',
      'generate_image',
      'analyze_media',
      'web_search',
      'print_document',
      'find_replace',
      'list_style_templates',
      'save_style_template',
      'list_commands',
      'run_command',
      'read_attachment',
      'attachment://',
      'transparentBackground',
      'dataSource',
      'setText',
      'layout-audit',
      'load_guide("create")',
      'load_guide("edit_script")',
      'load_guide("media")',
      'load_guide("data")',
      'decide',
    ]) {
      expect(hay).toContain(anchor)
    }
  })

  it('parses text formatting into a canonical script (bold, red, 28pt)', async () => {
    const runTool = vi.fn(async () => ({ output: 'applied', mutated: true, summary: 'script' }))
    const res = await executeSlidesIntent({
      intent: '把选中的文字加粗并改成红色，字号28pt',
      routed: routed('slides.text.format', '设置文字样式'),
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => elements,
      runTool,
    })
    expect(res.handled).toBe(true)
    expect(runTool).toHaveBeenCalledTimes(1)
    const [name, input] = runTool.mock.calls[0] as unknown as [string, Record<string, string>]
    expect(name).toBe('execute_slide_script')
    expect(input.code).toContain('"bold":true')
    expect(input.code).toContain('"color":"#FF0000"')
    expect(input.code).toContain('"fontSize":28')
    expect(input.code).toContain('"a"')
    expect(input.code).toContain('"b"')
  })

  it('align quick skill generates a script that the real interpreter executes', async () => {
    const runTool = vi.fn(async (_name: string, _input: Record<string, unknown>) => ({
      output: 'applied',
      mutated: true,
    }))
    const els = [
      { id: 'a', type: 'shape', text: 'A', x: 100, y: 60, w: 100, h: 80, rotation: 0 },
      { id: 'b', type: 'shape', text: 'B', x: 160, y: 200, w: 80, h: 80, rotation: 0 },
    ]
    await executeSlidesIntent({
      intent: '把选中的元素左对齐',
      routed: routed('slides.layout.align', '对齐元素'),
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => els,
      runTool,
    })
    const input = runTool.mock.calls[0]![1] as Record<string, string>
    const script = runLayoutScript(input.code!, els, { w: 1280, h: 720 })
    expect(script.error).toBeUndefined()
    expect(script.ops.find((o) => o.id === 'b')?.x).toBe(100)
  })

  it('spacing and page.move quick skills build the expected operations', async () => {
    const runTool = vi.fn(async (_name: string, _input: Record<string, unknown>) => ({
      output: 'applied',
      mutated: true,
    }))
    const els = [
      { id: 'a', type: 'shape', text: 'A', x: 0, y: 60, w: 100, h: 80, rotation: 0 },
      { id: 'b', type: 'shape', text: 'B', x: 150, y: 60, w: 100, h: 80, rotation: 0 },
      { id: 'c', type: 'shape', text: 'C', x: 260, y: 60, w: 100, h: 80, rotation: 0 },
    ]
    await executeSlidesIntent({
      intent: '把选中的元素水平间距调整为 20px',
      routed: routed('slides.layout.spacing', '调整元素间距'),
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => els,
      runTool,
    })
    const spacingCode = (runTool.mock.calls[0]![1] as { code: string }).code
    const script = runLayoutScript(spacingCode, els, { w: 1280, h: 720 })
    expect(script.error).toBeUndefined()
    expect(script.ops.find((o) => o.id === 'b')?.x).toBe(120)
    expect(script.ops.find((o) => o.id === 'c')?.x).toBe(240)

    runTool.mockClear()
    await executeSlidesIntent({
      intent: '把选中的元素水平等距分布',
      routed: routed('slides.layout.distribute', '均匀分布元素'),
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => els,
      runTool,
    })
    const distributeCode = (runTool.mock.calls[0]![1] as { code: string }).code
    const distributed = runLayoutScript(distributeCode, els, { w: 1280, h: 720 })
    expect(distributed.error).toBeUndefined()
    expect(distributed.ops.find((o) => o.id === 'b')?.x).toBe(130)
    expect(distributed.ops.find((o) => o.id === 'c')?.x).toBe(260)

    runTool.mockClear()
    await executeSlidesIntent({
      intent: '把第2页移到最前',
      routed: routed('slides.page.move', '移动页面'),
      slides: () => [slide(), slide(), slide()],
      current: () => 0,
      selectedElements: () => [],
      runTool,
    })
    expect(runTool).toHaveBeenCalledWith('apply_ops', {
      ops: [{ op: 'moveSlide', target: { slide: 1 }, to: 0 }],
    })
  })

  it('routes an unsupported generative skill back to the main model without running anything', async () => {
    const runTool = vi.fn()
    const res = await executeSlidesIntent({
      intent: '重做第 2 页',
      routed: routed('slides.page.redesign', '重做页面'),
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => [],
      runTool,
    })
    expect(res.handled).toBe(false)
    expect(res.summary).toBe('fallback')
    expect(runTool).not.toHaveBeenCalled()
  })

  it('shadow mode records the route with shadow:true and executes nothing', async () => {
    const route = vi.fn(async (_input: { shadow?: boolean }) =>
      routed('slides.background.set', '设置页面背景'),
    )
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route,
    }
    const runTool = vi.fn(async () => ({ output: 'applied', mutated: true }))
    const res = await executeSlidesIntent({
      intent: '把所有页背景改成深蓝色',
      slides: () => [blankSlide()],
      current: () => 0,
      selectedElements: () => [],
      decisionShadow: () => true,
      runTool,
    })
    expect(res.handled).toBe(false)
    expect(route).toHaveBeenCalledTimes(1)
    expect((route.mock.calls[0]![0] as { shadow?: boolean }).shadow).toBe(true)
    expect(runTool).not.toHaveBeenCalled()
  })

  it('falls back without executing when the decision route does not match', async () => {
    const runTool = vi.fn()
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => ({
        outcome: 'fallback',
        reason: 'none',
        skill: null,
        confidence: 0,
        alternatives: [],
        latencyMs: 0,
      }),
    }
    const res = await executeSlidesIntent({
      intent: '把背景改成深蓝色',
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => [],
      decisionEnabled: () => true,
      runTool,
    })
    expect(res.handled).toBe(false)
    expect(runTool).not.toHaveBeenCalled()
  })

  it('decide tool calls the local bridge and executes a background op via apply_ops', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: async () => routed('slides.background.set', '设置页面背景'),
    }
    let deckApplied = 0
    const applyTxn = vi.fn(async (req: { ops: unknown[] }) => ({
      applied: true,
      records: req.ops.map((_, i) => ({ op: 'setBackground', target: String(i) })),
      slides: [blankSlide(), blankSlide()],
    }))
    ;(globalThis as { window?: unknown }).window = { slidesApi: { applyTxn } }
    const two = [blankSlide(), blankSlide()]
    const deckAccess = {
      ...access(two),
      applyDeck: () => {
        deckApplied++
      },
    } as DeckAccess
    const res = await createSlidesSkill(deckAccess).executeTool({
      id: 'd',
      name: 'decide',
      input: { intent: '把所有页背景改成深蓝色' },
    })
    expect(res.mutated).toBe(true)
    expect(applyTxn).toHaveBeenCalledTimes(1)
    const ops = (applyTxn.mock.calls[0]![0] as { ops: unknown[] }).ops
    expect(ops).toEqual([
      { op: 'setBackground', target: { slide: 0 }, kind: 'solid', color: '#1F3864' },
      { op: 'setBackground', target: { slide: 1 }, kind: 'solid', color: '#1F3864' },
    ])
    expect(deckApplied).toBe(1)
  })

  it('decide tool self-disables when the local decision model is switched off', async () => {
    const route = vi.fn()
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route,
    }
    const res = await createSlidesSkill(access([slide()], false)).executeTool({
      id: 'd',
      name: 'decide',
      input: { intent: '把选中的文字加粗' },
    })
    expect(res.mutated).toBe(false)
    expect(route).not.toHaveBeenCalled()
    expect(res.output).toContain('未启用')
  })

  it('pre-route helper gates non-eligible turns and records shadow without executing', async () => {
    const route = vi.fn(async () => ({
      outcome: 'fallback' as const,
      reason: 'none',
      skill: null,
      confidence: 0,
      alternatives: [],
      latencyMs: 0,
    }))
    const executeIntent = vi.fn(async () => ({ output: 'ran', handled: false }))
    const context = { hasDocument: true, hasSelection: false }
    const denied = await preRouteEditorTurn({
      app: 'slides',
      intent: '把背景改成深蓝色',
      quickAllowed: false,
      routeAllowed: false,
      enabled: true,
      context,
      tool: { executeIntent },
      bridge: { decisionReady: async () => true, route },
    })
    expect(denied.result).toBeNull()
    expect(route).not.toHaveBeenCalled()
    const shadowed = await preRouteEditorTurn({
      app: 'slides',
      intent: '把背景改成深蓝色',
      quickAllowed: true,
      routeAllowed: true,
      enabled: true,
      shadow: true,
      context,
      tool: { executeIntent },
      bridge: { decisionReady: async () => true, route },
    })
    expect(shadowed.result).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({ app: 'slides', shadow: true, context }),
    )
    expect(executeIntent).not.toHaveBeenCalled()
  })

  it('normal pre-route executes a quick skill through agent-core end to end', async () => {
    const route = vi.fn(async (_input: unknown) => routed('slides.background.set', '设置页面背景'))
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route,
    }
    const applyTxn = vi.fn(async (req: { ops: unknown[] }) => ({
      applied: true,
      records: req.ops.map((_, i) => ({ op: 'setBackground', target: String(i) })),
      slides: [blankSlide(), blankSlide()],
    }))
    ;(globalThis as { window?: unknown }).window = { slidesApi: { applyTxn } }
    const skill = createSlidesSkill(access([blankSlide(), blankSlide()]))
    const outcome = await preRouteEditorTurn({
      app: 'slides',
      intent: '把所有页背景改成深蓝色',
      quickAllowed: false,
      routeAllowed: true,
      enabled: true,
      shadow: false,
      context: { hasDocument: true, hasSelection: false },
      tool: skill,
      bridge: { decisionReady: async () => true, route },
    })
    const res = outcome.result
    expect(res).not.toBeNull()
    expect(res && 'mutated' in res ? res.mutated : false).toBe(true)
    expect(res && 'output' in res ? res.output : '').toContain('Applied 2 op(s)')
    expect(applyTxn).toHaveBeenCalledTimes(1)
  })

  it('pre-route times out quickly to the main LLM and never runs a late route', async () => {
    const route = vi.fn(() => new Promise<never>(() => {}))
    const executeIntent = vi.fn(async () => ({ output: 'late', handled: true }))
    const outcome = await preRouteEditorTurn({
      app: 'slides',
      intent: '把选中的文字加粗',
      quickAllowed: false,
      routeAllowed: true,
      enabled: true,
      shadow: false,
      context: { hasDocument: true, hasSelection: true },
      tool: { executeIntent },
      bridge: { decisionReady: async () => true, route },
      timeoutMs: 20,
    })
    expect(outcome.result).toBeNull()
    expect(route).toHaveBeenCalledTimes(1)
    expect(executeIntent).not.toHaveBeenCalled()
  })

  it('pre-route returns the prompt plan when the route does not execute a skill', async () => {
    resetDecisionRouteState()
    const executeIntent = vi.fn(async () => ({ output: 'ran', handled: true }))
    const route = vi.fn(async (_input: unknown): Promise<DecisionRouteResult> => ({
      outcome: 'fallback',
      reason: 'none',
      skill: null,
      confidence: 0,
      alternatives: [],
      latencyMs: 1,
      plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 },
    }))
    const outcome = await preRouteEditorTurn({
      app: 'slides',
      intent: '你好',
      quickAllowed: false,
      routeAllowed: true,
      enabled: true,
      shadow: false,
      context: { hasDocument: true, hasSelection: false },
      tool: { executeIntent },
      bridge: { decisionReady: async () => true, route },
    })
    expect(outcome.result).toEqual({
      plan: { mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 },
      execution: null,
    })
    expect(executeIntent).not.toHaveBeenCalled()
    expect(route.mock.calls[0]![0]).toMatchObject({ app: 'slides', plan: true })
  })

  it('decide tool bounds the route wait and falls back when the local model stalls', async () => {
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route: () => new Promise<never>(() => {}),
    }
    const runTool = vi.fn(async () => ({ output: 'applied', mutated: true }))
    const started = Date.now()
    const res = await executeSlidesIntent({
      intent: '把所有页背景改成深蓝色',
      slides: () => [blankSlide()],
      current: () => 0,
      selectedElements: () => [],
      decisionEnabled: () => true,
      runTool,
    })
    expect(res.handled).toBe(false)
    expect(runTool).not.toHaveBeenCalled()
    expect(Date.now() - started).toBeLessThan(5000)
  }, 15000)

  it('shows the decision-model alternatives when it is unsure', async () => {
    const runTool = vi.fn(async () => ({ output: 'applied', mutated: true }))
    const res = await executeSlidesIntent({
      intent: '把选中的文字加粗',
      routed: {
        ...routed('slides.text.format', '设置文字样式'),
        outcome: 'ask',
        alternatives: [
          { id: 'slides.text.format', label: '设置文字样式', probability: 0.52 },
          { id: 'slides.background.set', label: '设置页面背景', probability: 0.33 },
        ],
      },
      slides: () => [slide()],
      current: () => 0,
      selectedElements: () => elements,
      runTool,
    })
    expect(res.handled).toBe(false)
    expect(res.summary).toBe('ask user')
    expect(res.output).toContain('决策模型不确定')
    expect(res.output).toContain('设置文字样式')
    expect(runTool).not.toHaveBeenCalled()
  })
})

describe('Slides zero-model quick command', () => {
  afterEach(() => {
    delete (globalThis as { localModels?: unknown }).localModels
    delete (globalThis as { window?: unknown }).window
  })

  it('matches whole-sentence slide commands and leaves questions/ambiguous wording to the model', () => {
    expect(matchSlidesQuickIntent('把所有页背景改成深蓝色')).toEqual({
      skillId: 'slides.background.set',
      label: '设置页面背景',
    })
    expect(matchSlidesQuickIntent('把选中的文字加粗')?.skillId).toBe('slides.text.format')
    expect(matchSlidesQuickIntent('把选中的元素左对齐')?.skillId).toBe('slides.layout.align')
    expect(matchSlidesQuickIntent('把选中的文字左对齐')).toBeNull()
    expect(matchSlidesQuickIntent('把选中的字体改成微软雅黑')).toBeNull()
    expect(matchSlidesQuickIntent('把所有页背景改成深蓝色并解释原因')).toBeNull()
    expect(matchSlidesQuickIntent('把每一页都刷成深蓝色')).toBeNull()
    expect(matchSlidesQuickIntent('帮我设计一套新的版式')).toBeNull()
  })

  it('runs the real slide tool in shadow/disabled mode without asking either route', async () => {
    const route = vi.fn(async () => routed('slides.background.set', '设置页面背景'))
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route,
    }
    const applyTxn = vi.fn(async (req: { ops: unknown[] }) => ({
      applied: true,
      records: req.ops.map((_, i) => ({ op: 'setBackground', target: String(i) })),
      slides: [blankSlide(), blankSlide()],
    }))
    ;(globalThis as { window?: unknown }).window = { slidesApi: { applyTxn } }
    const skill = createSlidesSkill({
      ...access([blankSlide(), blankSlide()], false),
      decisionShadow: () => true,
    } as DeckAccess)
    const quick = await skill.executeQuickIntent('把所有页背景改成深蓝色')
    expect(quick?.command.skillId).toBe('slides.background.set')
    expect(quick?.execution.handled).toBe(true)
    expect(route).not.toHaveBeenCalled()
    expect(applyTxn).toHaveBeenCalledTimes(1)
    const ops = (applyTxn.mock.calls[0]![0] as { ops: unknown[] }).ops
    expect(ops).toEqual([
      { op: 'setBackground', target: { slide: 0 }, kind: 'solid', color: '#1F3864' },
      { op: 'setBackground', target: { slide: 1 }, kind: 'solid', color: '#1F3864' },
    ])
  })

  it('pre-route with the shared LLM fallback inputs still executes the local route', async () => {
    const route = vi.fn(async (_input: unknown) => routed('slides.background.set', '设置页面背景'))
    ;(globalThis as { localModels?: unknown }).localModels = {
      decisionReady: async () => true,
      route,
    }
    const applyTxn = vi.fn(async (req: { ops: unknown[] }) => ({
      applied: true,
      records: req.ops.map((_, i) => ({ op: 'setBackground', target: String(i) })),
      slides: [blankSlide(), blankSlide()],
    }))
    ;(globalThis as { window?: unknown }).window = { slidesApi: { applyTxn } }
    const skill = createSlidesSkill(access([blankSlide(), blankSlide()], true))
    const outcome = await preRouteEditorTurn({
      app: 'slides',
      intent: '把每一页都刷成深蓝色',
      quickAllowed: false,
      routeAllowed: true,
      enabled: true,
      shadow: false,
      context: { hasDocument: true, hasSelection: false },
      tool: skill,
      transport: { stream: () => ({ cancel: () => {} }) } as never,
      candidates: [{ id: 'slides.background.set', label: '设置页面背景', when: '背景' }],
    })
    const res = outcome.result
    expect(res).not.toBeNull()
    expect(res && 'mutated' in res ? res.mutated : false).toBe(true)
    expect(applyTxn).toHaveBeenCalledTimes(1)
    expect(route).toHaveBeenCalledTimes(1)
    expect(route.mock.calls[0]?.[0]).toMatchObject({ app: 'slides' })
    expect('shadow' in (route.mock.calls[0]?.[0] as object)).toBe(false)
  })

  it('targets the named page, resolves last-page moves, scoped replace and notes wording', async () => {
    const runTool = vi.fn(async (_name: string, _input: unknown) => ({
      output: 'Applied',
      mutated: true,
    }))
    const base = {
      slides: () => [blankSlide(), blankSlide(), blankSlide()],
      current: () => 0,
      selectedElements: () => [],
      runTool: runTool as never,
    }
    await executeSlidesIntent({
      intent: '把第2页背景改成深蓝色',
      routed: routed('slides.background.set', '设置页面背景'),
      ...base,
    })
    expect(runTool.mock.calls[0]?.[1]).toEqual({
      ops: [{ op: 'setBackground', target: { slide: 1 }, kind: 'solid', color: '#1F3864' }],
    })
    runTool.mockClear()
    await executeSlidesIntent({
      intent: '把最后一页移到最前',
      routed: routed('slides.page.move', '移动页面'),
      ...base,
    })
    expect(runTool.mock.calls[0]?.[1]).toEqual({
      ops: [{ op: 'moveSlide', target: { slide: 2 }, to: 0 }],
    })
    runTool.mockClear()
    await executeSlidesIntent({
      intent: '把演示文稿里的 alpha 换成 gamma',
      routed: routed('slides.find_replace', '查找替换'),
      ...base,
    })
    expect(runTool.mock.calls[0]).toEqual(['find_replace', { find: 'alpha', replace: 'gamma' }])
    runTool.mockClear()
    await executeSlidesIntent({
      intent: '给当前页添加备注：你好',
      routed: routed('slides.notes.set', '设置演讲者备注'),
      ...base,
    })
    expect(runTool.mock.calls[0]?.[1]).toEqual({
      ops: [{ op: 'setNotes', target: { slide: 0 }, text: '你好' }],
    })
  })
})
