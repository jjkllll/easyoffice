/**
 * Parameters for the sheets skills. Same rule as the docs resolver: the model
 * picks the skill, this file decides what the operations look like — never the
 * other way round.
 */

export type SheetsSkillId =
  | 'sheets.freeze-header'
  | 'sheets.header-format'
  | 'sheets.text.format'
  | 'sheets.number-format'
  | 'sheets.alignment'
  | 'sheets.find-replace'

export interface ResolvedSheetsSkill {
  ops: Array<Record<string, unknown>>
  explanation: string
  needsInput?: Array<{ name: string; label: string; options: string[] }>
}

export interface SheetsSkillContext {
  /** frozen grid selection at send time: A1 range on a sheet */
  selection?: { a1: string; sheetId: string } | null
}

/** `$active` follows the sheet the user has open (resolved by the host). */
const ACTIVE = '$active'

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

function explicitRange(intent: string): string | undefined {
  const m = /\b([A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)\b/i.exec(intent)
  return m?.[1]?.toUpperCase()
}

/** Explicit A1 range wins; otherwise use the frozen selection; undefined = no target. */
function targetRange(
  intent: string,
  context: SheetsSkillContext,
): { sheetId: string; range: string } | undefined {
  const explicit = explicitRange(intent)
  if (explicit) return { sheetId: ACTIVE, range: explicit }
  const selection = context.selection
  if (selection && selection.a1.trim())
    return { sheetId: selection.sheetId || ACTIVE, range: selection.a1.trim() }
  return undefined
}

const rangeInput = (label: string): ResolvedSheetsSkill => ({
  ops: [],
  explanation: '',
  needsInput: [{ name: 'range', label, options: ['请先选中范围', '或写明范围（如 A1:C1）'] }],
})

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

export function resolveSheetsSkill(
  skillId: SheetsSkillId,
  intent: string,
  context: SheetsSkillContext = {},
): ResolvedSheetsSkill {
  if (skillId === 'sheets.freeze-header') {
    const rows = /两行|2\s*行/.test(intent) ? 2 : 1
    const columns = /首列|第一列|左侧/.test(intent) ? 1 : 0
    return {
      ops: [{ op: 'set_freeze', sheetId: ACTIVE, rows, columns }],
      explanation: `冻结${rows > 1 ? `前 ${rows} 行` : '首行'}${columns > 0 ? '与首列' : ''}`,
    }
  }

  if (skillId === 'sheets.header-format') {
    const wantsBold = /加粗|粗体/.test(intent)
    const noBold = /不要加粗|不用加粗|不加粗/.test(intent)
    // "表头居中/填充" must not silently add bold: bold only when asked or when
    // the request is a generic header-style request with no other single action.
    const otherSingleAction = /(居中|填充|底色|背景|对齐)/.test(intent) && !wantsBold
    const bold = !noBold && !otherSingleAction
    const centered = /居中/.test(intent)
    const fill = /黄/.test(intent)
      ? '#FFF2CC'
      : /蓝/.test(intent)
        ? '#DDEBF7'
        : /灰/.test(intent)
          ? '#F2F2F2'
          : undefined
    return {
      ops: [
        {
          op: 'format_range',
          sheetId: ACTIVE,
          range: '1:1',
          format: {
            ...(bold ? { bold: true } : {}),
            ...(centered ? { horizontalAlign: 'center' } : {}),
            ...(fill ? { fillColor: fill } : {}),
          },
        },
      ],
      explanation: `表头${bold ? '加粗' : ''}${centered ? '、居中' : ''}${fill ? '、填色' : ''}`,
    }
  }

  const target = targetRange(intent, context)
  if (skillId === 'sheets.find-replace') {
    const parsed = parseFindReplace(intent)
    if (!parsed || parsed.find === '') {
      return {
        ops: [],
        explanation: '',
        needsInput: [{ name: 'replace', label: '查找替换', options: ['请说“把 X 改成 Y”'] }],
      }
    }
    if (!target)
      return {
        ops: [],
        explanation: '',
        needsInput: [{ name: 'range', label: '替换范围', options: ['请先选中范围', '或写明范围（如 A1:C1）'] }],
      }
    return {
      ops: [{ op: 'find_replace', sheetId: target.sheetId, range: target.range, find: parsed.find, replace: parsed.replace }],
      explanation: `把 ${target.range} 中的“${parsed.find}”替换为“${parsed.replace}”`,
    }
  }

  if (skillId === 'sheets.text.format') {
    if (!target) return rangeInput('格式范围')
    const format: Record<string, unknown> = {}
    const flag = (field: string, on: RegExp, off: RegExp) => {
      if (off.test(intent)) format[field] = false
      else if (on.test(intent)) format[field] = true
    }
    flag('bold', /加粗|粗体|\bbold\b/i, /(?:取消|去掉|不要|清除|不加)\s*(?:加粗|粗体)|\bunbold\b/i)
    flag('italic', /斜体|\bitalic\b/i, /(?:取消|去掉|不要|清除|不)\s*斜体|\bunitalic\b/i)
    flag('underline', /下划线|\bunderline\b/i, /(?:取消|去掉|不要|清除)\s*下划线/i)
    flag('strikethrough', /删除线|\bstrike/i, /(?:取消|去掉|不要|清除)\s*删除线/i)
    if (/恢复(?:默认|自动)?(?:颜色|字体)?|取消颜色|清除颜色/.test(intent)) format.fontColor = null
    else {
      const color = colorFromIntent(intent)
      if (color) format.fontColor = color
    }
    const sizeText = /(\d+(?:\.\d+)?)\s*(?:pt|磅)/i.exec(intent)
    const sizeName = Object.keys(SIZE_NAMES).find((name) => intent.includes(name))
    if (sizeText) format.fontSize = Number(sizeText[1])
    else if (sizeName) format.fontSize = SIZE_NAMES[sizeName]
    if (Object.keys(format).length === 0) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'format', label: '文字格式', options: ['加粗', '斜体', '下划线', '红色', '12pt'] },
        ],
      }
    }
    return {
      ops: [{ op: 'format_range', sheetId: target.sheetId, range: target.range, format }],
      explanation: `调整 ${target.range} 的文字格式（${Object.keys(format).join('、')}）`,
    }
  }

  if (skillId === 'sheets.number-format') {
    if (!target) return rangeInput('数字格式范围')
    const decimals = /0位小数|整数/.test(intent)
      ? ''
      : /两位小数|2位小数/.test(intent)
        ? '.00'
        : /一位小数|1位小数/.test(intent)
          ? '.0'
          : undefined
    let numberFormat: string | undefined
    if (/百分比|百分数|%/i.test(intent)) numberFormat = `0${decimals ?? '.0'}%`
    else if (/日期|date/i.test(intent)) numberFormat = 'yyyy-mm-dd'
    else if (/人民币|RMB|CNY|¥/i.test(intent))
      numberFormat = `[$¥-804]#,##0${decimals ?? '.00'}`
    else if (/美元|USD|\$/i.test(intent))
      numberFormat = `[$$-409]#,##0${decimals ?? '.00'}`
    else if (/欧元|EUR|€/i.test(intent))
      numberFormat = `[$€-x-euro2]#,##0${decimals ?? '.00'}`
    else if (/英镑|GBP|£/i.test(intent))
      numberFormat = `[$£-809]#,##0${decimals ?? '.00'}`
    else if (/千分位|thousands/i.test(intent)) numberFormat = `#,##0${decimals ?? ''}`
    else if (/小数|decimal/i.test(intent)) numberFormat = `0${decimals ?? '.00'}`
    else if (/数值|数字|number/i.test(intent)) numberFormat = `#,##0${decimals ?? '.00'}`
    if (!numberFormat) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'format', label: '数字格式', options: ['百分比', '货币', '千分位', '两位小数', '日期'] },
        ],
      }
    }
    return {
      ops: [{ op: 'format_range', sheetId: target.sheetId, range: target.range, format: { numberFormat } }],
      explanation: `把 ${target.range} 的数字格式设为 ${numberFormat}`,
    }
  }

  // sheets.alignment
  if (!target) return rangeInput('对齐范围')
  const format: Record<string, unknown> = {}
  if (/取消换行|不换行/.test(intent)) format.wrapText = false
  else if (/自动换行|换行/.test(intent)) format.wrapText = true
  if (/垂直居中|上下居中/.test(intent)) format.verticalAlign = 'center'
  else if (/顶端对齐|靠上/.test(intent)) format.verticalAlign = 'top'
  else if (/底端对齐|靠下/.test(intent)) format.verticalAlign = 'bottom'
  const horizontalIntent = intent.replace(/垂直居中|上下居中/g, '')
  if (/左对齐|靠左/.test(horizontalIntent)) format.horizontalAlign = 'left'
  else if (/右对齐|靠右/.test(horizontalIntent)) format.horizontalAlign = 'right'
  else if (/居中对齐|水平居中|居中/.test(horizontalIntent)) format.horizontalAlign = 'center'
  if (Object.keys(format).length === 0) {
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'format', label: '对齐方式', options: ['左对齐', '居中', '右对齐', '垂直居中', '自动换行'] },
      ],
    }
  }
  return {
    ops: [{ op: 'format_range', sheetId: target.sheetId, range: target.range, format }],
    explanation: `调整 ${target.range} 的对齐/换行（${Object.keys(format).join('、')}）`,
  }
}
