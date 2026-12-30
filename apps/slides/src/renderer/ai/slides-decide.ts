import {
  DECISION_ROUTE_TIMEOUT_MS,
  looksLikeSimpleCommand,
  type DecisionRouteResult,
  type DecisionSkillExecution,
} from '@easyoffice/agent-core'
import type { RenderSlide } from '@easyoffice/pptx-render'
import type { LayoutScriptElement } from './layout-script'

/** Result of one existing Slides tool, as the quick-skill executor already returns it. */
export interface SlidesToolResult {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
}

export type SlidesToolRunner = (
  name: string,
  input: Record<string, unknown>,
) => Promise<SlidesToolResult>

export interface SlidesDecideDeps {
  intent: string
  routed?: DecisionRouteResult
  params?: Record<string, unknown>
  decisionEnabled?: () => boolean
  decisionShadow?: () => boolean
  slides: () => RenderSlide[]
  current: () => number
  selectedElements: () => LayoutScriptElement[]
  runTool: SlidesToolRunner
  /** quick-command path: already has a routed skill and must ignore model availability/shadow */
  direct?: boolean
}

type Params = Record<string, unknown>

const QUICK_SKILLS = new Set([
  'slides.text.format',
  'slides.layout.align',
  'slides.layout.distribute',
  'slides.layout.spacing',
  'slides.page.add',
  'slides.page.duplicate',
  'slides.page.move',
  'slides.background.set',
  'slides.notes.set',
  'slides.find_replace',
  'slides.print',
  'slides.style.list',
  'slides.style.save',
])

const COLOR_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/深蓝|dark blue/i, '#1F3864'],
  [/浅蓝|light blue/i, '#5B9BD5'],
  [/蓝色|蓝|blue/i, '#0070C0'],
  [/深绿|dark green/i, '#375623'],
  [/浅绿|light green/i, '#70AD47'],
  [/绿色|绿|green/i, '#00B050'],
  [/黄色|黄|yellow/i, '#FFFF00'],
  [/橙色|橙|orange/i, '#ED7D31'],
  [/紫色|紫|purple/i, '#7030A0'],
  [/粉色|粉|pink/i, '#FFC0CB'],
  [/灰色|灰|gray|grey/i, '#808080'],
  [/黑色|黑|black/i, '#000000'],
  [/白色|白|white/i, '#FFFFFF'],
  [/红色|红|red/i, '#FF0000'],
]

const FONT_SIZE_WORDS: Record<string, number> = {
  初号: 42,
  小初: 36,
  一号: 26,
  小一: 24,
  二号: 22,
  小二: 18,
  三号: 16,
  小三: 15,
  四号: 14,
  小四: 12,
  五号: 10.5,
  小五: 9,
  六号: 7.5,
  小六: 6.5,
  七号: 5.5,
  八号: 5,
}

function asRecord(v: unknown): Params {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Params) : {}
}

function fallback(output: string): DecisionSkillExecution {
  return { output, summary: 'fallback', handled: false }
}

export interface SlidesQuickIntent {
  skillId: string
  label: string
}

/** Whole-sentence quick commands; selection-based formatting requires a selected element phrase. */
export function matchSlidesQuickIntent(intent: string): SlidesQuickIntent | null {
  if (!looksLikeSimpleCommand(intent)) return null
  const text = intent.trim()
  if (/(选中|所选)/.test(text)) {
    if (/(等距|均匀|分布|平均)/.test(text)) {
      return { skillId: 'slides.layout.distribute', label: '均匀分布元素' }
    }
    if (/间距/.test(text)) return { skillId: 'slides.layout.spacing', label: '调整元素间距' }
    if (
      /(对齐|居中|靠左|靠右|靠上|靠下)/.test(text) &&
      /(元素|形状|文本框|对象|图形)/.test(text)
    ) {
      return { skillId: 'slides.layout.align', label: '对齐元素' }
    }
    if (
      /(加粗|粗体|斜体|下划线|字号|颜色|红色|蓝色|绿色|黑色|白色|灰色|紫色|橙色|粉色)/.test(
        text,
      )
    ) {
      return { skillId: 'slides.text.format', label: '设置文字样式' }
    }
  }
  if (/空白页|空白幻灯片/.test(text) && /(新增|添加|增加|插入|加一页)/.test(text)) {
    return { skillId: 'slides.page.add', label: '新增空白页' }
  }
  if (/(移动|移到|挪到)/.test(text) && /(页|幻灯片)/.test(text)) {
    return { skillId: 'slides.page.move', label: '移动页面' }
  }
  if (
    /背景/.test(text) &&
    /(页|幻灯片|演示文稿|当前)/.test(text) &&
    /(设为|设置|改成|改为|换成|调成)/.test(text)
  ) {
    return { skillId: 'slides.background.set', label: '设置页面背景' }
  }
  if (
    /备注/.test(text) &&
    /(页|幻灯片)/.test(text) &&
    /(添加|设置|写入|清空|删除|改为|改成)/.test(text)
  ) {
    return { skillId: 'slides.notes.set', label: '设置演讲者备注' }
  }
  if (/(替换|换成)/.test(text) && /(演示文稿|幻灯片|所有页|整份)/.test(text)) {
    return { skillId: 'slides.find_replace', label: '查找替换' }
  }
  if (/打印/.test(text) && /(演示文稿|幻灯片|页)/.test(text)) {
    return { skillId: 'slides.print', label: '打印演示文稿' }
  }
  return null
}

function done(result: SlidesToolResult, summary: string): DecisionSkillExecution {
  return {
    output: result.output,
    summary: result.summary || summary,
    ...(result.isError ? { isError: true } : {}),
    ...(result.mutated ? { mutated: true } : {}),
    handled: !result.isError,
  }
}

function hexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const m = /#([0-9a-fA-F]{6})\b/.exec(value) || /#([0-9a-fA-F]{3})\b/.exec(value)
  if (!m) return undefined
  const h = m[1]!
  return h.length === 3
    ? `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`.toUpperCase()
    : `#${h}`.toUpperCase()
}

function colorFrom(text: string, params: Params): string | undefined {
  const explicit = hexColor(params.color ?? params.textColor) ?? hexColor(text)
  if (explicit) return explicit
  const named = typeof params.color === 'string' ? params.color : text
  for (const [re, hex] of COLOR_WORDS) if (re.test(named)) return hex
  return undefined
}

function fontSizeFrom(text: string, params: Params): number | undefined {
  const p = params.fontSizePt ?? params.fontSize
  if (typeof p === 'number' && Number.isFinite(p) && p >= 1 && p <= 400) return p
  for (const [word, pt] of Object.entries(FONT_SIZE_WORDS)) if (text.includes(word)) return pt
  const m = /(\d+(?:\.\d+)?)\s*(?:pt|磅)/i.exec(text)
  if (m) {
    const n = Number(m[1])
    if (Number.isFinite(n) && n >= 1 && n <= 400) return n
  }
  return undefined
}

function pageFrom(text: string): number | undefined {
  const m = /第\s*(\d+)\s*页/.exec(text) ?? /(?:page|slide)\s*(\d+)/i.exec(text)
  if (!m) return undefined
  const n = Number(m[1])
  return Number.isInteger(n) && n >= 1 ? n - 1 : undefined
}

function clampPage(index: number, total: number): number | undefined {
  if (!Number.isInteger(index) || index < 0 || index >= total) return undefined
  return index
}

function scriptFor(targetIds: string[], body: string): string {
  return `const ids = ${JSON.stringify(targetIds)};\n${body}`
}

function alignBody(axis: 'x' | 'y', mode: 'start' | 'center' | 'end'): string {
  const edgeStart = axis === 'x' ? 'e.x' : 'e.y'
  const size = axis === 'x' ? 'e.w' : 'e.h'
  const p = axis === 'x' ? 'x' : 'y'
  return [
    'const es = els.filter(e => ids.includes(e.id));',
    "if (es.length < 2) return 'need at least 2 elements';",
    'let lo = Infinity, hi = -Infinity;',
    `for (const e of es) { if (${edgeStart} < lo) lo = ${edgeStart}; if (${edgeStart} + ${size} > hi) hi = ${edgeStart} + ${size}; }`,
    mode === 'start'
      ? `for (const e of es) setBox(e.id, { ${p}: lo });`
      : mode === 'end'
        ? `for (const e of es) setBox(e.id, { ${p}: hi - ${size} });`
        : `for (const e of es) setBox(e.id, { ${p}: (lo + hi) / 2 - ${size} / 2 });`,
    "return 'aligned ' + es.length + ' elements';",
  ].join('\n')
}

function distributeBody(axis: 'x' | 'y'): string {
  const start = axis === 'x' ? 'x' : 'y'
  const size = axis === 'x' ? 'w' : 'h'
  const p = axis === 'x' ? 'x' : 'y'
  return [
    'const es = els.filter(e => ids.includes(e.id));',
    "if (es.length < 3) return 'need at least 3 elements';",
    `es.sort((a, b) => a.${start} - b.${start});`,
    'const first = es[0], last = es[es.length - 1];',
    `let total = 0; for (const e of es) total += e.${size};`,
    `const gap = ((last.${start} + last.${size}) - first.${start} - total) / (es.length - 1);`,
    `let at = first.${start};`,
    `for (const e of es) { setBox(e.id, { ${p}: at }); at += e.${size} + gap; }`,
    "return 'distributed ' + es.length + ' elements';",
  ].join('\n')
}

function spacingBody(axis: 'x' | 'y', gap: number): string {
  const start = axis === 'x' ? 'x' : 'y'
  const size = axis === 'x' ? 'w' : 'h'
  const p = axis === 'x' ? 'x' : 'y'
  const g = JSON.stringify(gap)
  return [
    'const es = els.filter(e => ids.includes(e.id));',
    "if (es.length < 2) return 'need at least 2 elements';",
    `es.sort((a, b) => a.${start} - b.${start});`,
    `let at = es[0].${start};`,
    `for (const e of es) { setBox(e.id, { ${p}: at }); at += e.${size} + ${g}; }`,
    "return 'spaced ' + es.length + ' elements by ' + " + g + ';',
  ].join('\n')
}

async function routeFromBridge(
  deps: SlidesDecideDeps,
  shadow = false,
): Promise<DecisionRouteResult | null> {
  const bridge = (
    globalThis as {
      localModels?: {
        decisionReady?: () => Promise<boolean>
        route?: (input: unknown) => Promise<DecisionRouteResult>
      }
    }
  ).localModels
  if (!bridge?.route) return null
  try {
    const slides = deps.slides()
    let timer: ReturnType<typeof setTimeout> | undefined
    const routed = await Promise.race([
      (async () => {
        if (bridge.decisionReady && !(await bridge.decisionReady())) return null
        return bridge.route!({
          app: 'slides',
          intent: deps.intent,
          context: {
            hasDocument: slides.length > 0,
            hasSelection: deps.selectedElements().length > 0,
          },
          ...(shadow ? { shadow: true } : {}),
        })
      })(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SLIDES_PRE_ROUTE_TIMEOUT_MS)
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)
    return routed
  } catch {
    return null
  }
}

function alignMode(
  text: string,
  params: Params,
): { axis: 'x' | 'y'; mode: 'start' | 'center' | 'end' } | null {
  const p = typeof params.align === 'string' ? params.align.toLowerCase() : ''
  const t = text
  if (p === 'top') return { axis: 'y', mode: 'start' }
  if (p === 'bottom') return { axis: 'y', mode: 'end' }
  if (p === 'left') return { axis: 'x', mode: 'start' }
  if (p === 'right') return { axis: 'x', mode: 'end' }
  if (p === 'center') return { axis: 'x', mode: 'center' }
  if (p === 'middle' || /(?:垂直|上下)居中|middle|vertical center/i.test(t))
    return { axis: 'y', mode: 'center' }
  if (/顶(?:部|端)?对齐|靠上|align top|top align/i.test(t)) return { axis: 'y', mode: 'start' }
  if (/底(?:部|端)?对齐|靠下|align bottom|bottom align/i.test(t)) return { axis: 'y', mode: 'end' }
  if (/右对齐|靠右|align right/i.test(t)) return { axis: 'x', mode: 'end' }
  if (/水平居中|居中对齐|居中|align center|center/i.test(t)) return { axis: 'x', mode: 'center' }
  if (/左对齐|靠左|align left/i.test(t)) return { axis: 'x', mode: 'start' }
  return null
}

/**
 * Execute one user intent through the local decision model and the existing
 * canonical tool surface. The decision model only picks a skill; every
 * parameter and mutation here is validated and applied by the host.
 */
export async function executeSlidesIntent(deps: SlidesDecideDeps): Promise<DecisionSkillExecution> {
  const intent = deps.intent.trim()
  if (!intent) return fallback('intent 不能为空。')
  if (!deps.direct) {
    if (deps.decisionShadow?.() === true) {
      if (!deps.routed) await routeFromBridge(deps, true)
      return fallback('当前为决策模型影子模式：只记录路由，不执行操作；请按常规方式完成。')
    }
    if (!deps.routed && deps.decisionEnabled && !deps.decisionEnabled()) {
      return fallback('本地决策模型未启用或未就绪：请按常规方式自己选择工具完成这个请求。')
    }
  }
  const routed = deps.routed ?? (await routeFromBridge(deps))
  if (routed && routed.outcome === 'ask' && routed.alternatives.length > 0) {
    const options = routed.alternatives
      .map((alt) => `${alt.label}（${Math.round(alt.probability * 100)}%）`)
      .join('、')
    return { ...fallback(`决策模型不确定：${options}。请向用户确认。`), summary: 'ask user' }
  }
  if (!routed || routed.outcome !== 'skill' || !routed.skill) {
    return fallback('决策路由未接管：请按常规方式自己选择工具完成这个请求。')
  }
  const id = routed.skill.id
  if (!QUICK_SKILLS.has(id)) {
    return fallback(
      `识别为「${routed.skill.label}」，该请求需要主模型按常规工具/生成管线处理，请不要自己猜测执行。`,
    )
  }
  const params = asRecord(deps.params)
  const slides = deps.slides()
  const current = clampPage(deps.current(), slides.length) ?? 0
  const selected = deps.selectedElements().filter((e) => !e.locked && !(e.inGroup && !e.groupId))

  if (id === 'slides.text.format') {
    const style: Params = {}
    if (params.bold === true || /加粗|粗体|\bbold\b/i.test(intent)) style.bold = true
    if (params.italic === true || /斜体|\bitalic\b/i.test(intent)) style.italic = true
    if (params.underline === true || /下划线|\bunderline\b/i.test(intent)) style.underline = true
    const color = colorFrom(intent, params)
    if (color) style.color = color
    const size = fontSizeFrom(intent, params)
    if (size !== undefined) style.fontSize = size
    const family = typeof params.fontFamily === 'string' ? params.fontFamily.trim() : ''
    if (family) style.fontFamily = family
    if (/(?:字体(?!大小)|font\s*family|\bfont\b(?!\s*size))/i.test(intent) && !family)
      return fallback('字体替换需要主模型确认字体名：请用常规工具完成。')
    if (Object.keys(style).length === 0)
      return fallback('没有识别到具体文字样式：请用常规工具完成。')
    const ids = selected
      .filter((e) => (e.type === 'text' || e.type === 'shape') && e.text.trim())
      .map((e) => e.id)
    if (ids.length === 0) return fallback('请先选中要修改的文字元素。')
    const code = scriptFor(
      ids,
      `for (const id of ids) setStyle(id, ${JSON.stringify(style)});\nreturn 'styled ' + ids.length + ' elements';`,
    )
    return done(
      await deps.runTool('execute_slide_script', { slideIndex: current, code }),
      routed.skill.label,
    )
  }

  if (id === 'slides.layout.align') {
    const mode = alignMode(intent, params)
    if (!mode) return fallback('请说明对齐方式（左/右/水平居中/顶/底/垂直居中）。')
    const ids = selected.map((e) => e.id)
    if (ids.length < 2) return fallback('请先选中至少两个元素再对齐。')
    const code = scriptFor(ids, alignBody(mode.axis, mode.mode))
    return done(
      await deps.runTool('execute_slide_script', { slideIndex: current, code }),
      routed.skill.label,
    )
  }

  if (id === 'slides.layout.distribute') {
    const axis: 'x' | 'y' = /垂直|纵向|上下|vertical/i.test(intent) ? 'y' : 'x'
    if (!/等距|均匀|平均|distribute|evenly/i.test(intent) && params.distribute !== true)
      return fallback('请说明要水平还是垂直等距排列。')
    const ids = selected.map((e) => e.id)
    if (ids.length < 3) return fallback('请先选中至少三个元素再均匀分布。')
    const code = scriptFor(ids, distributeBody(axis))
    return done(
      await deps.runTool('execute_slide_script', { slideIndex: current, code }),
      routed.skill.label,
    )
  }

  if (id === 'slides.layout.spacing') {
    const m = /间距(?:改为|设为|设置为|调整为|调整到|改成)?\s*(\d+(?:\.\d+)?)\s*(?:px|像素)?/.exec(
      intent,
    )
    const gap = typeof params.gap === 'number' ? params.gap : m ? Number(m[1]) : Number.NaN
    if (!Number.isFinite(gap) || gap < 0 || gap > 1000)
      return fallback('请说明间距的具体像素值（0–1000）。')
    const axis: 'x' | 'y' = /垂直|纵向|上下|vertical/i.test(intent) ? 'y' : 'x'
    const ids = selected.map((e) => e.id)
    if (ids.length < 2) return fallback('请先选中至少两个元素再调整间距。')
    const code = scriptFor(ids, spacingBody(axis, gap))
    return done(
      await deps.runTool('execute_slide_script', { slideIndex: current, code }),
      routed.skill.label,
    )
  }

  const namedPage = pageFrom(intent)
  const targetPage = namedPage !== undefined ? clampPage(namedPage, slides.length) : current

  if (id === 'slides.page.add') {
    if (slides.length === 0) return fallback('当前没有演示文稿。')
    const last = /末尾|最后(?:一)?页|最后|末端|at the end/i.test(intent)
    const at = last ? slides.length - 1 : (targetPage ?? slides.length - 1)
    return done(
      await deps.runTool('apply_ops', { ops: [{ op: 'addBlankSlide', target: { slide: at } }] }),
      routed.skill.label,
    )
  }

  if (id === 'slides.page.duplicate') {
    if (targetPage === undefined) return fallback('要复制的页面不存在。')
    return done(
      await deps.runTool('apply_ops', {
        ops: [{ op: 'duplicateSlide', target: { slide: targetPage } }],
      }),
      routed.skill.label,
    )
  }

  if (id === 'slides.page.move') {
    if (slides.length === 0) return fallback('要移动的页面不存在。')
    const source =
      namedPage ??
      (/最后一?页|最后页|末页|last\s+(?:slide|page)/i.test(intent)
        ? slides.length - 1
        : /第一页|首页|first\s+(?:slide|page)/i.test(intent)
          ? 0
          : /当前页|current\s+(?:slide|page)/i.test(intent)
            ? current
            : undefined)
    if (source === undefined) return fallback('要移动的是哪一页？请说明页号。')
    const to = /最前|开头|第一个|first|top/i.test(intent)
      ? 0
      : /最后|末尾|最后页|last|end/i.test(intent)
        ? slides.length - 1
        : undefined
    if (to === undefined)
      return fallback('快速路径目前只支持移到最前或最后；中间位置请用常规工具完成。')
    return done(
      await deps.runTool('apply_ops', {
        ops: [{ op: 'moveSlide', target: { slide: source }, to }],
      }),
      routed.skill.label,
    )
  }

  if (id === 'slides.background.set') {
    const color = colorFrom(intent, params)
    if (!color) return fallback('没有识别到背景颜色，请说明颜色或十六进制色值。')
    const all = /所有页|全部页|每一?页|整个演示|所有幻灯片|all slides|every slide/i.test(intent)
    const pages = all ? slides.map((_, i) => i) : [targetPage]
    const ops = pages.map((slide) => ({
      op: 'setBackground',
      target: { slide },
      kind: 'solid',
      color,
    }))
    return done(await deps.runTool('apply_ops', { ops }), routed.skill.label)
  }

  if (id === 'slides.notes.set') {
    if (targetPage === undefined) return fallback('目标页面不存在。')
    let text = typeof params.text === 'string' ? params.text : undefined
    if (text === undefined) {
      if (/清空|删除|去掉|清除|clear|remove/i.test(intent)) text = ''
      else {
        const m =
          /(?:演讲者备注|备注|notes?)\s*(?:改为|改成|设为|设置为|添加|写|是|[:：])\s*([\s\S]+)$/i.exec(
            intent,
          ) ??
          /(?:添加|设置|写入|写|加)\s*(?:演讲者)?\s*备注\s*(?:为|是|[:：])?\s*([\s\S]+)$/i.exec(
            intent,
          )
        text = m?.[1]?.trim()
      }
    }
    if (text === undefined) return fallback('没有识别到备注内容，请用常规工具完成。')
    return done(
      await deps.runTool('apply_ops', {
        ops: [{ op: 'setNotes', target: { slide: targetPage }, text }],
      }),
      routed.skill.label,
    )
  }

  if (id === 'slides.find_replace') {
    let find = typeof params.find === 'string' ? params.find : ''
    let replace = typeof params.replace === 'string' ? params.replace : ''
    if (!find) {
      const scoped = intent
        .replace(/(?:整个|整份)?(?:演示文稿|幻灯片|所有页|全部页)(?:里的|中的|里的所有|中的全部)?\s*/g, '')
        .trim()
      const m =
        /^(?:把|将)?\s*(.+?)\s*(?:全部|都)?\s*(?:替换为|替换成|改成|改为|换成|换为)\s*(.+?)\s*[。.!！]?$/.exec(
          scoped,
        ) ??
        /^(?:查找|替换|replace)\s*[:：]?\s*(.+?)\s*(?:替换为|改为|→|->)\s*(.+?)\s*$/i.exec(intent)
      if (m) {
        find = m[1]!.replace(/^["'“”‘’]|["'“”‘’]$/g, '').trim()
        replace = m[2]!.replace(/^["'“”‘’]|["'“”‘’]$/g, '').trim()
      }
    }
    if (!find || find.length > 80) return fallback('没有识别到要替换的文字，请用常规工具完成。')
    return done(await deps.runTool('find_replace', { find, replace }), routed.skill.label)
  }

  if (id === 'slides.print') {
    const input: Params = {}
    const copies = /(\d+)\s*(?:份|copies?)/i.exec(intent)
    if (copies) input.copies = Number(copies[1])
    if (/双面|duplex/i.test(intent)) input.duplex = 'longEdge'
    const handout = /(?:讲义|handout)\s*(\d)/i.exec(intent)
    if (handout) input.layout = `handout${handout[1]}`
    if (/备注|notes/i.test(intent)) input.layout = 'notes'
    if (/大纲|outline/i.test(intent)) input.layout = 'outline'
    if (typeof params.layout === 'string') input.layout = params.layout
    if (typeof params.copies === 'number') input.copies = params.copies
    if (typeof params.duplex === 'string') input.duplex = params.duplex
    if (typeof params.printer === 'string') input.printer = params.printer
    if (targetPage !== undefined && /第\s*\d+\s*页|page/i.test(intent))
      input.slides = [targetPage + 1]
    return done(await deps.runTool('print_document', input), routed.skill.label)
  }

  if (id === 'slides.style.list') {
    return done(await deps.runTool('list_style_templates', {}), routed.skill.label)
  }

  if (id === 'slides.style.save') {
    let name = typeof params.name === 'string' ? params.name.trim() : ''
    if (!name) {
      const m = /(?:模板|template)\s*(?:名称|名字)?\s*[:：]?\s*([\w\u4e00-\u9fff-]{1,40})/i.exec(
        intent,
      )
      if (m) name = m[1]!.trim()
    }
    if (!name) return fallback('请说明要保存的模板名称。')
    return done(await deps.runTool('save_style_template', { name }), routed.skill.label)
  }

  return fallback('该技能尚未接入快速执行：请用常规工具完成。')
}

export const SLIDES_PRE_ROUTE_TIMEOUT_MS = DECISION_ROUTE_TIMEOUT_MS
