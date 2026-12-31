/**
 * Turning "把标题放大一点" into concrete ops.
 *
 * The decision model picks the skill; this module resolves the parameters, and
 * it is deliberately deterministic: no model is asked to invent a font size.
 * Four parameter shapes are handled (absolute, relative, enumerated, target) —
 * the same classification the routing plan documents.
 */

export type DocsSkillId =
  | 'docs.set-font'
  | 'docs.set-size'
  | 'docs.set-spacing'
  | 'docs.set-alignment'
  | 'docs.set-indent'
  | 'docs.set-heading-level'
  | 'docs.set-list'
  | 'docs.text.format'
  | 'docs.find-replace'

export interface DocsOpTarget {
  scope?: 'selection' | 'document'
  nodeType?: 'docHeading' | 'docParagraph' | 'docListItem'
  headingLevel?: number
  headingLevels?: number[]
}

export interface ResolvedSkill {
  ops: Array<Record<string, unknown>>
  /** what the user will read in the confirmation/summary */
  explanation: string
  /** set when a parameter is missing and the user has to pick */
  needsInput?: Array<{ name: string; label: string; options: string[] }>
}

/** The size ladder the ribbon's A+/A- uses; "大一点" is one step up this list. */
export const SIZE_LADDER = [
  8, 9, 10, 10.5, 11, 12, 14, 15, 16, 18, 20, 22, 24, 26, 28, 32, 36, 42, 48, 56, 64, 72,
]

const SIZE_NAMES: Record<string, number> = {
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
}

export const FONT_NAMES = [
  '宋体',
  '黑体',
  '楷体',
  '仿宋',
  '微软雅黑',
  '思源宋体',
  '思源黑体',
  '等线',
  '方正舒体',
  'Arial',
  'Times New Roman',
  'Calibri',
  'Georgia',
  'Helvetica',
]

const COLOR_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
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

function colorFromIntent(intent: string): string | undefined {
  const hex = /#([0-9a-fA-F]{6})\b/.exec(intent) ?? /#([0-9a-fA-F]{3})\b/.exec(intent)
  if (hex) {
    const h = hex[1]!
    return (
      '#' +
      (h.length === 3 ? h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]! : h)
    ).toUpperCase()
  }
  return COLOR_NAMES.find(([re]) => re.test(intent))?.[1]
}

function parseFindReplace(intent: string): { find: string; replace: string } | undefined {
  const quoted =
    /(?:把|将)\s*["'“”‘’「」](.+?)["'“”‘’「」]\s*(?:改成|改为|替换为|替换成|换成)\s*["'“”‘’「」](.*?)["'“”‘’「」]/.exec(
      intent,
    ) ??
    /replace\s+["'](.+?)["']\s+with\s+["'](.*?)["']/i.exec(intent)
  if (quoted) return { find: quoted[1]!, replace: quoted[2]! }
  const plain = /(?:把|将)\s*(.+?)\s*(?:改成|改为|替换为|替换成|换成)\s*(.+?)(?:[。.!！?？]|$)/.exec(
    intent.trim(),
  )
  if (!plain) return undefined
  return { find: plain[1]!, replace: plain[2]! }
}

/** "放大一点" is one ladder step; "大两号"/"明显大一点" is two. */
function relativeSteps(text: string): number {
  if (/两|二/.test(text) && /号|档|级/.test(text)) return 2
  if (/三/.test(text) && /号|档|级/.test(text)) return 3
  if (/明显|大幅|很多/.test(text)) return 2
  return 1
}

function stepFrom(base: number, direction: 1 | -1, steps: number): number {
  const index = SIZE_LADDER.findIndex((size) => size >= base)
  const start = index === -1 ? SIZE_LADDER.length - 1 : index
  const next = Math.min(SIZE_LADDER.length - 1, Math.max(0, start + direction * steps))
  return SIZE_LADDER[next] ?? base
}

/** Where the edit lands: a selection wins, then a node-type phrase, then the document. */
export function resolveTarget(intent: string, hasSelection: boolean): DocsOpTarget {
  if (hasSelection && /选中|所选|这段|这几段|选区/.test(intent)) return { scope: 'selection' }
  if (/正文|普通段落/.test(intent)) return { nodeType: 'docParagraph' }
  const targetIntent = intent.replace(
    /(?:改成|改为|设为|设置成|设置为|调整成|调整到|变成|降为|升为|降到|升到)\s*(?:第\s*)?[一二三四五六1-6]\s*级(?:标题)?/g,
    '',
  )
  if (/小标题/.test(targetIntent)) {
    const level = headingLevelFromIntent(targetIntent)
    return level !== undefined
      ? { nodeType: 'docHeading', headingLevel: level }
      : { nodeType: 'docHeading', headingLevels: [2, 3, 4, 5, 6] }
  }
  if (/标题/.test(targetIntent)) {
    const level = headingLevelFromIntent(targetIntent)
    if (level !== undefined) return { nodeType: 'docHeading', headingLevel: level }
    // "所有/全部/各级标题" means every heading; plain "标题" keeps legacy level-1 behavior.
    if (/(?:所有|全部|各级|每[一]?[个]?)(?:的)?标题|标题[^，。；;]{0,6}(?:全部|所有|各级)/.test(targetIntent)) {
      return { nodeType: 'docHeading' }
    }
    return { nodeType: 'docHeading', headingLevel: 1 }
  }
  if (/(?:所有|全部|各级|每个|每一)(?:的)?段落|全文|整篇文档|整个文档|所有内容|全部内容/.test(intent)) {
    return { scope: 'document' }
  }
  return hasSelection ? { scope: 'selection' } : { scope: 'document' }
}

function headingLevelFromIntent(intent: string): number | undefined {
  const digit = /(?:第\s*)?([1-6])\s*级/.exec(intent)
  if (digit) return Number(digit[1])
  const chinese = /([一二三四五六])\s*级/.exec(intent)
  if (!chinese) return undefined
  return '一二三四五六'.indexOf(chinese[1]!) + 1
}

/** Resolve one skill + its intent into ops, or report what is missing. */
export function resolveDocsSkill(
  skillId: DocsSkillId,
  intent: string,
  context: {
    hasSelection: boolean
    currentSizePt?: number
    currentFont?: string
    target?: DocsOpTarget
    params?: Record<string, unknown>
  },
): ResolvedSkill {
  const target = context.target ?? resolveTarget(intent, context.hasSelection)
  const params = context.params

  if (skillId === 'docs.text.format') {
    const style: Record<string, unknown> = {}
    const flag = (field: string, on: RegExp, off: RegExp) => {
      if (off.test(intent)) style[field] = false
      else if (on.test(intent)) style[field] = true
    }
    // Allow a short target between the removal verb and the style, e.g.
    // "取消标题加粗". The off branch is checked before the on branch.
    const off = (style: string): RegExp =>
      new RegExp(
        `(?:取消|去掉|不要|不加|清除|移除|去除|关闭|关掉)[^，。；;]{0,8}(?:${style})|(?:${style})[^，。；;]{0,8}(?:取消|去掉|清除|移除|去除|关闭|关掉|不要)`,
        'i',
      )
    flag('bold', /加粗|粗体|\bbold\b/i, new RegExp(`(?:${off('加粗|粗体').source}|\\bunbold\\b)`, 'i'))
    flag('italic', /斜体|\bitalic\b/i, new RegExp(`(?:${off('斜体').source}|\\bunitalic\\b)`, 'i'))
    flag('underline', /下划线|\bunderline\b/i, off('下划线'))
    flag('strike', /删除线|\bstrike\b/i, off('删除线'))
    if (/恢复(?:默认|自动)?(?:颜色)?|取消颜色|清除颜色|自动颜色/.test(intent)) {
      style.color = null
    } else {
      const color = colorFromIntent(intent)
      if (color) style.color = color
    }
    if (params) {
      for (const field of ['bold', 'italic', 'underline', 'strike']) {
        if (typeof params[field] === 'boolean') style[field] = params[field]
      }
      if (typeof params.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(params.color)) {
        style.color = params.color.toUpperCase()
      }
    }
    if (Object.keys(style).length === 0) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'format', label: '文字样式', options: ['加粗', '斜体', '下划线', '删除线', '红色'] },
        ],
      }
    }
    return {
      ops: [{ op: 'setFont', target, ...style }],
      explanation: `调整${describeTarget(target)}的文字样式（${Object.keys(style).join('、')}）`,
    }
  }

  if (skillId === 'docs.find-replace') {
    const hinted =
      typeof params?.find === 'string' && params.find !== '' &&
      typeof params?.replace === 'string'
        ? { find: params.find, replace: params.replace }
        : undefined
    const parsed = hinted ?? parseFindReplace(intent)
    if (!parsed || parsed.find === '') {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'replace', label: '替换', options: ['请说“把 X 改成 Y”'] },
        ],
      }
    }
    const selectionTarget =
      context.hasSelection &&
      (context.target?.scope === 'selection' || /选中|选区|这段|当前段落|这几段/.test(intent))
        ? ({ scope: 'selection' } as const)
        : undefined
    return {
      ops: [
        {
          op: 'findReplace',
          find: parsed.find,
          replace: parsed.replace,
          ...(selectionTarget ? { target: selectionTarget } : {}),
        },
      ],
      explanation: `把${selectionTarget ? '选中范围' : '全文'}中的“${parsed.find}”替换为“${parsed.replace}”`,
    }
  }

  if (skillId === 'docs.set-font') {
    const fontHint =
      typeof params?.fontFamily === 'string' ? params.fontFamily.trim().toLowerCase() : ''
    const hinted = fontHint
      ? FONT_NAMES.find((name) => name.toLowerCase() === fontHint)
      : undefined
    const font = hinted ?? FONT_NAMES.find((name) => intent.toLowerCase().includes(name.toLowerCase()))
    if (!font) {
      return {
        ops: [],
        explanation: '',
        needsInput: [{ name: 'font', label: '字体', options: FONT_NAMES.slice(0, 8) }],
      }
    }
    return {
      ops: [{ op: 'setFont', target, fontFamily: font }],
      explanation: `把${`${describeTarget(target)}`}设为 ${font}`,
    }
  }

  if (skillId === 'docs.set-size') {
    const overrideSize =
      typeof params?.fontSize === 'number'
        ? params.fontSize
        : typeof params?.fontSize === 'string'
          ? SIZE_NAMES[params.fontSize.trim()] ??
            Number(/^(\d+(?:\.\d+)?)\s*(?:pt|磅)?$/i.exec(params.fontSize.trim())?.[1])
          : undefined
    if (overrideSize !== undefined && Number.isFinite(overrideSize) && overrideSize >= 6 && overrideSize <= 96) {
      return {
        ops: [{ op: 'setFont', target, fontSize: overrideSize }],
        explanation: `把${describeTarget(target)}设为 ${overrideSize}pt`,
      }
    }
    const named = Object.keys(SIZE_NAMES).find((name) => intent.includes(name))
    if (named) {
      const size = SIZE_NAMES[named]!
      return {
        ops: [{ op: 'setFont', target, fontSize: size }],
        explanation: `把${describeTarget(target)}设为 ${named}（${size}pt）`,
      }
    }
    const exact = /(\d+(?:\.\d+)?)\s*(?:pt|磅|号字|像素)?/.exec(
      intent.replace(/[一二三四五六七八九十]级/g, ''),
    )
    if (exact && Number(exact[1]) >= 6 && Number(exact[1]) <= 96) {
      const size = Number(exact[1])
      return {
        ops: [{ op: 'setFont', target, fontSize: size }],
        explanation: `把${describeTarget(target)}设为 ${size}pt`,
      }
    }
    // relative: 大一点 / 小一点 / 再大些 / 放大
    if (/放大|变大|增大|改大|大一点|大些|大[一二两三四五]?号/.test(intent)) {
      const base = context.currentSizePt ?? 12
      const size = stepFrom(base, 1, relativeSteps(intent))
      return {
        ops: [{ op: 'setFont', target, fontSize: size }],
        explanation: `把${describeTarget(target)}放大一档：${base}pt → ${size}pt`,
      }
    }
    if (/缩小|变小|减小|小一点|小些|小[一二两三四五]?号/.test(intent)) {
      const base = context.currentSizePt ?? 12
      const size = stepFrom(base, -1, relativeSteps(intent))
      return {
        ops: [{ op: 'setFont', target, fontSize: size }],
        explanation: `把${describeTarget(target)}缩小一档：${base}pt → ${size}pt`,
      }
    }
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'size', label: '字号', options: ['小四 12pt', '四号 14pt', '三号 16pt'] },
      ],
    }
  }

  if (skillId === 'docs.set-alignment') {
    const raw = typeof params?.align === 'string' ? params.align.trim().toLowerCase() : ''
    const allowed = ['left', 'center', 'right', 'justify'] as const
    const cancel =
      /(?:取消|去掉|清除|不要)\s*(?:居中|中间对齐|右对齐|两端对齐|分散对齐|对齐)(?:方式)?/.test(intent) ||
      /(?:恢复|改回)(?:为)?\s*默认(?:对齐)?/.test(intent)
    const align =
      allowed.find((value) => value === raw) ??
      (cancel
        ? 'left'
        : /居中|中间|center/.test(intent)
          ? 'center'
          : /右对齐|靠右|right/.test(intent)
            ? 'right'
            : /两端|分散|justify/.test(intent)
              ? 'justify'
              : /左对齐|靠左|left/.test(intent)
                ? 'left'
                : undefined)
    if (!align) {
      return {
        ops: [],
        explanation: '',
        needsInput: [{ name: 'align', label: '对齐方式', options: ['左对齐', '居中', '右对齐', '两端对齐'] }],
      }
    }
    const label =
      align === 'center' ? '居中' : align === 'right' ? '右对齐' : align === 'justify' ? '两端对齐' : '左对齐'
    return {
      ops: [{ op: 'setParagraphFormat', target, align }],
      explanation: `把${describeTarget(target)}设为${label}`,
    }
  }

  if (skillId === 'docs.set-indent') {
    const patch: Record<string, string | number> = {}
    for (const key of ['indentFirstLine', 'indentLeft', 'indentRight'] as const) {
      const value = params?.[key]
      if (typeof value === 'number' && Number.isFinite(value)) patch[key] = value
      else if (typeof value === 'string' && value.trim()) patch[key] = value.trim()
    }
    if (Object.keys(patch).length === 0) {
      const clears: Array<[string, RegExp]> = [
        ['indentFirstLine', /(?:取消|去掉|清除|不要)\s*(?:首行缩进|首行)/],
        ['indentLeft', /(?:取消|去掉|清除|不要)\s*(?:左缩进|左侧缩进)/],
        ['indentRight', /(?:取消|去掉|清除|不要)\s*(?:右缩进|右侧缩进)/],
      ]
      for (const [key, pattern] of clears) {
        if (pattern.test(intent)) patch[key] = 0
      }
    }
    if (Object.keys(patch).length === 0) {
      const patterns: Array<[string, RegExp]> = [
        [
          'indentFirstLine',
          /(?:首行缩进|首行)\s*(?:为|设为|设置成|设置|改成|调整成|调整到)?\s*(\d+(?:\.\d+)?)\s*(字符|厘米|毫米|磅|pt|cm|mm)?/i,
        ],
        [
          'indentLeft',
          /(?:左缩进|左侧缩进)\s*(?:为|设为|设置成|设置|改成|调整成|调整到)?\s*(\d+(?:\.\d+)?)\s*(字符|厘米|毫米|磅|pt|cm|mm)?/i,
        ],
        [
          'indentRight',
          /(?:右缩进|右侧缩进)\s*(?:为|设为|设置成|设置|改成|调整成|调整到)?\s*(\d+(?:\.\d+)?)\s*(字符|厘米|毫米|磅|pt|cm|mm)?/i,
        ],
      ]
      for (const [key, pattern] of patterns) {
        const hit = pattern.exec(intent)
        if (hit) patch[key] = `${hit[1]}${hit[2] ?? '字符'}`
      }
    }
    if (Object.keys(patch).length === 0) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          {
            name: 'indent',
            label: '缩进量',
            options: ['首行缩进 2 字符', '左缩进 2 字符', '右缩进 1 厘米'],
          },
        ],
      }
    }
    return {
      ops: [{ op: 'setParagraphFormat', target, ...patch }],
      explanation: `调整${describeTarget(target)}的缩进（${Object.keys(patch).join('、')}）`,
    }
  }

  if (skillId === 'docs.set-heading-level') {
    const action = /(?:改成|改为|设为|设置成|设置为|调整成|调整到|变成|降为|升为|降到|升到)\s*(?:第\s*)?([一二三四五六1-6])\s*级/.exec(intent)
    const rawLevel = params?.level
    let level = typeof rawLevel === 'number' && Number.isInteger(rawLevel) ? rawLevel : undefined
    if (level === undefined && action) {
      level = /^[1-6]$/.test(action[1]!) ? Number(action[1]) : '一二三四五六'.indexOf(action[1]!) + 1
    }
    if (level === undefined || level < 0 || level > 6) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'level', label: '目标标题级别', options: ['1 级', '2 级', '3 级', '正文'] },
        ],
      }
    }
    return {
      ops: [{ op: 'setHeadingLevel', target, level }],
      explanation: level === 0 ? `把${describeTarget(target)}改为正文段落` : `把${describeTarget(target)}改为 ${level} 级标题`,
    }
  }

  if (skillId === 'docs.set-list') {
    const rawKind = typeof params?.kind === 'string' ? params.kind.trim().toLowerCase() : ''
    const kind =
      rawKind === 'bullet' || rawKind === 'number'
        ? rawKind
        : /项目符号|无序列表|\bbullet\b/i.test(intent)
          ? 'bullet'
          : /编号|有序列表|\bnumber\b/i.test(intent)
            ? 'number'
            : undefined
    if (!kind) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'list', label: '列表类型', options: ['项目符号', '编号'] },
        ],
      }
    }
    const label = kind === 'bullet' ? '项目符号列表' : '编号列表'
    return {
      ops: [{ op: 'setList', target, kind }],
      explanation: `把${describeTarget(target)}转换为${label}`,
    }
  }

  // spacing
  if (typeof params?.lineSpacing === 'number' && Number.isFinite(params.lineSpacing) && params.lineSpacing > 0 && params.lineSpacing <= 10) {
    return {
      ops: [{ op: 'setParagraphFormat', target, lineSpacing: params.lineSpacing }],
      explanation: `把${describeTarget(target)}的行距设为 ${params.lineSpacing} 倍`,
    }
  }
  const multiple =
    /(\d+(?:\.\d+)?)\s*倍/.exec(intent)?.[1] ??
    (/双倍/.test(intent)
      ? '2'
      : /单倍/.test(intent)
        ? '1'
        : /一倍半|1\.5/.test(intent)
          ? '1.5'
          : undefined)
  if (multiple === undefined) {
    return {
      ops: [],
      explanation: '',
      needsInput: [{ name: 'spacing', label: '行距', options: ['单倍', '1.5 倍', '双倍'] }],
    }
  }
  const value = Number(multiple)
  return {
    ops: [{ op: 'setParagraphFormat', target, lineSpacing: value }],
    explanation: `把${describeTarget(target)}的行距设为 ${value} 倍`,
  }
}

function describeTarget(target: DocsOpTarget): string {
  if (target.scope === 'selection') return '选中的文字'
  if (target.scope === 'document') return '全文'
  if (target.nodeType === 'docHeading') {
    if (target.headingLevels !== undefined) {
      if (target.headingLevels.length === 5 && target.headingLevels.every((level, index) => level === index + 2)) {
        return '各级小标题（2–6 级）'
      }
      return `${target.headingLevels.join('、')} 级标题`
    }
    if (target.headingLevel !== undefined) return `${target.headingLevel} 级标题`
    return '所有标题'
  }
  return '正文段落'
}
