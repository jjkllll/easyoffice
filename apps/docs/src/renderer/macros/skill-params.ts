/**
 * Turning "把标题放大一点" into concrete ops.
 *
 * The decision model picks the skill; this module resolves the parameters, and
 * it is deliberately deterministic: no model is asked to invent a font size.
 * Four parameter shapes are handled (absolute, relative, enumerated, target) —
 * the same classification the routing plan documents.
 */

export type DocsSkillId = 'docs.set-font' | 'docs.set-size' | 'docs.set-spacing'

export interface DocsOpTarget {
  scope?: 'selection' | 'document'
  nodeType?: 'docHeading' | 'docParagraph' | 'docListItem'
  headingLevel?: number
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

const FONT_NAMES = [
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
  if (hasSelection && /选中|这段|这几段|选区/.test(intent)) return { scope: 'selection' }
  if (/正文|普通段落/.test(intent)) return { nodeType: 'docParagraph' }
  if (/标题/.test(intent)) {
    // "一级标题" / "二级标题" pick the level; plain "标题" means the top level
    const level = /一\s*级/.test(intent)
      ? 1
      : /二\s*级/.test(intent)
        ? 2
        : /三\s*级/.test(intent)
          ? 3
          : 1
    return { nodeType: 'docHeading', headingLevel: level }
  }
  return hasSelection ? { scope: 'selection' } : { scope: 'document' }
}

/** Resolve one skill + its intent into ops, or report what is missing. */
export function resolveDocsSkill(
  skillId: DocsSkillId,
  intent: string,
  context: { hasSelection: boolean; currentSizePt?: number; currentFont?: string },
): ResolvedSkill {
  const target = resolveTarget(intent, context.hasSelection)

  if (skillId === 'docs.set-font') {
    const font = FONT_NAMES.find((name) => intent.toLowerCase().includes(name.toLowerCase()))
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

  // spacing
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
  if (target.nodeType === 'docHeading') return `${target.headingLevel ?? 1} 级标题`
  return '正文段落'
}
