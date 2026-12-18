/** Parameters for the pdf skills: the direction and explicit page scope are read from the sentence. */

export type PdfSkillId = 'pdf.rotate-all' | 'pdf.rotate-pages' | 'pdf.delete-pages'

export interface ResolvedPdfSkill {
  ops: Array<Record<string, unknown>>
  explanation: string
  needsInput?: Array<{ name: string; label: string; options: string[] }>
}

export interface PdfSkillContext {
  /** 1-based current page and total pages from the open document */
  currentPage?: number
  pageCount?: number
}

function direction(intent: string): 90 | -90 | 180 | undefined {
  if (/180|倒过|颠倒/.test(intent)) return 180
  if (/逆时针|左转|-90/.test(intent)) return -90
  if (/顺时针|右转|90/.test(intent)) return 90
  return undefined
}

/** 1-based page numbers from phrases like 第1-3页 / 第2、4页 / page 2 / current page. */
function pagesFromIntent(intent: string, currentPage?: number): number[] | undefined {
  if (/当前页|current page|this page/i.test(intent)) return currentPage ? [currentPage] : undefined
  const found: number[] = []
  const addItem = (item: string) => {
    const range = /^(\d+)\s*[-~–—到至]\s*(\d+)$/.exec(item.trim())
    const single = /^(\d+)$/.exec(item.trim())
    const from = Number(range?.[1] ?? single?.[1] ?? 0)
    const to = Number(range?.[2] ?? range?.[1] ?? single?.[1] ?? 0)
    if (from > 0 && to >= from) for (let p = from; p <= to; p++) found.push(p)
  }
  // 第1页、第2-3页 / 第1、3页 / page 2 / pages 1-3,5
  const patterns = [
    /第\s*(\d+(?:\s*[-~–—到至]\s*\d+)?(?:\s*[,、，]\s*\d+(?:\s*[-~–—到至]\s*\d+)?)*)\s*页/g,
    /(?:pages?|p\.?)\s*(\d+(?:\s*[-~–—到至]\s*\d+)?(?:\s*[,，]\s*\d+(?:\s*[-~–—到至]\s*\d+)?)*)/gi,
  ]
  for (const pattern of patterns) {
    for (const m of intent.matchAll(pattern)) {
      for (const item of m[1]!.split(/[,、，]/)) addItem(item)
    }
  }
  const unique = [...new Set(found)].sort((a, b) => a - b)
  return unique.length > 0 ? unique : undefined
}

export function resolvePdfSkill(
  skillId: PdfSkillId,
  intent: string,
  context: PdfSkillContext = {},
): ResolvedPdfSkill {
  if (skillId === 'pdf.rotate-all') {
    const dir = direction(intent)
    if (dir === undefined) {
      return {
        ops: [],
        explanation: '',
        needsInput: [
          { name: 'direction', label: '旋转方向', options: ['顺时针 90°', '逆时针 90°', '180°'] },
        ],
      }
    }
    const count = context.pageCount ?? 0
    if (count < 1) {
      return {
        ops: [],
        explanation: '',
        needsInput: [{ name: 'pages', label: '页面范围', options: ['当前文档没有页面'] }],
      }
    }
    // apply_ops expects 0-based original page indices; all pages = 0..pageCount-1.
    const pages = Array.from({ length: count }, (_, i) => i)
    return {
      ops: [{ op: 'rotatePages', pages, dir }],
      explanation: `把所有页面旋转 ${dir}°`,
    }
  }

  const current = context.currentPage
  const pages = pagesFromIntent(intent, current)
  const count = context.pageCount ?? 0
  if (!pages) {
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'pages', label: '页面范围', options: ['当前页', '第 1 页', '第 1-3 页'] },
      ],
    }
  }
  if (count > 0 && pages.some((p) => p < 1 || p > count)) {
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'pages', label: `页面必须存在于 1-${count}`, options: ['当前页', '重新说明页号'] },
      ],
    }
  }
  const zeroBased = pages.map((p) => p - 1)
  const label = pages.length === 1 ? `第 ${pages[0]} 页` : `第 ${pages.join('、')} 页`
  if (skillId === 'pdf.delete-pages') {
    return {
      ops: zeroBased.map((pageIndex) => ({ op: 'deletePage', pageIndex })),
      explanation: `删除${label}`,
    }
  }
  const dir = direction(intent)
  if (dir === undefined) {
    return {
      ops: [],
      explanation: '',
      needsInput: [
        { name: 'direction', label: '旋转方向', options: ['顺时针 90°', '逆时针 90°', '180°'] },
      ],
    }
  }
  return {
    ops: [{ op: 'rotatePages', pages: zeroBased, dir }],
    explanation: `把${label}旋转 ${dir}°`,
  }
}
