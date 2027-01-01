/**
 * Natural-language print requests → the structured PrintJobRequest the Docs
 * print pipeline consumes. Kept pure so the deterministic fast path, the AI
 * tool and the print-dialog range share the same page-number grammar.
 *
 * Page numbers are 1-based physical pages (the pagination preview's sheets).
 * "张/份/套" are copies; a quantifier after an explicit page selection is
 * treated as copies, while a bare "两张" without pages is clarified.
 */
import type { PrintDuplex } from '../shared/ipc'
import type { PrintJobRequest } from './print-job'

export interface PrintContext {
  pageCount?: number
  currentPage?: number
}

export type PrintIntentResult =
  | { kind: 'request'; request: PrintJobRequest; explanation: string }
  | { kind: 'clarify'; question: string }
  | { kind: 'error'; error: string }

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}

function parseNumberToken(token: string): number | null {
  const text = token.trim()
  if (/^\d+$/.test(text)) return Number(text)
  if (!text) return null
  let total = 0
  let current = 0
  let saw = false
  for (const ch of text) {
    const digit = CN_DIGITS[ch]
    if (digit !== undefined) {
      current = digit
      saw = true
    } else if (ch === '十') {
      if (current === 0) current = 1
      total += current * 10
      current = 0
      saw = true
    } else if (ch === '百') {
      if (current === 0) current = 1
      total += current * 100
      current = 0
      saw = true
    } else {
      return null
    }
  }
  return saw ? total + current : null
}

function chineseToArabic(text: string): string {
  return text.replace(/[零〇一二两三四五六七八九十百]+/g, (token) => {
    const value = parseNumberToken(token)
    return value === null ? token : String(value)
  })
}

function parseNumericPages(expression: string, pageCount?: number): number[] | null {
  const clean = expression
    .replace(/[，,、;；]/g, ',')
    .replace(/[到至]/g, '-')
    .replace(/[~～〜—–]/g, '-')
    .replace(/\s+/g, '')
  if (!clean) return null
  if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(clean)) return null
  const out = new Set<number>()
  for (const part of clean.split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part)
    if (!range) return null
    const from = Number(range[1])
    const to = Number(range[2] ?? range[1])
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > to) return null
    if (pageCount !== undefined && (from > pageCount || to > pageCount)) return null
    for (let n = from; n <= to; n++) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

function formatPages(pages: PrintJobRequest['pages'], pageCount?: number): string {
  if (pages === undefined || pages === 'all') return '全部页'
  const nums = typeof pages === 'string' ? parseNumericPages(pages, pageCount) : pages
  if (!nums || nums.length === 0) return String(pages)
  const ranges: string[] = []
  for (const n of nums) {
    const last = ranges[ranges.length - 1]
    const match = last ? /^(\d+)(?:-(\d+))?$/.exec(last) : null
    if (match && Number(match[2] ?? match[1]) + 1 === n) {
      ranges[ranges.length - 1] = `${match[1]}-${n}`
    } else {
      ranges.push(String(n))
    }
  }
  return `第${ranges.join('、')}页`
}

const DUPLEX_LABEL: Record<PrintDuplex, string> = {
  simplex: '单面',
  longEdge: '双面长边',
  shortEdge: '双面短边',
}

export function describePrintRequest(request: PrintJobRequest): string {
  const pages = formatPages(request.pages)
  const copies = Math.max(1, Math.min(99, Number(request.copies ?? 1)))
  const duplex = request.duplex ?? 'simplex'
  const list =
    Array.isArray(request.pages) && request.pages.length > 0
      ? request.pages.length
      : typeof request.pages === 'string' && request.pages !== 'all'
        ? parseNumericPages(request.pages)?.length
        : undefined
  const sheets =
    list === undefined
      ? ''
      : duplex === 'simplex'
        ? `，共${list * copies}张纸`
        : `，约${Math.ceil(list / 2) * copies}张纸`
  return `${pages}，${copies}份，${DUPLEX_LABEL[duplex]}${sheets}`
}

/**
 * Parse a whole user sentence. Returns null when the sentence is not a print
 * request (so normal editing/chat routing stays untouched).
 */
export function parsePrintIntent(text: string, context: PrintContext = {}): PrintIntentResult | null {
  const original = text.normalize('NFKC').trim()
  if (!original || !/(打印|列印|印出来|打印出来)/.test(original)) return null
  if (/(?:打印|列印).{0,8}(?:成|为|到)\s*(?:PDF|pdf)|(?:导出|另存为).{0,8}PDF/.test(original)) return null
  if (/(?:打印预览|打印设置|打印机设置|打印属性|添加打印机)/.test(original)) return null
  let work = chineseToArabic(original)
  const ambiguous = (question: string): PrintIntentResult => ({ kind: 'clarify', question })
  const fail = (error: string): PrintIntentResult => ({ kind: 'error', error })

  // copies: explicit 份/套; trailing 张 after an explicit page phrase is also copies
  let copies = 1
  const copyMatch = /各?\s*(\d+)\s*(?:份|套)/.exec(work)
  if (copyMatch) {
    copies = Number(copyMatch[1])
    work = work.replace(copyMatch[0], '')
  } else {
    const zhang = /(\d+)\s*张(?:\s*(?:纸|打印)?)?\s*$/.exec(work)
    if (zhang) {
      if (!/页|幻灯片/.test(work)) {
        return ambiguous('“两张”是指打印全部内容 2 份，还是打印某两页？请说明页码和份数。')
      }
      copies = Number(zhang[1])
      work = work.replace(zhang[0], '')
    }
  }
  if (!Number.isInteger(copies) || copies < 1 || copies > 99) {
    return fail('打印份数必须是 1 到 99 之间的整数。')
  }

  // duplex
  let duplex: PrintDuplex = 'simplex'
  if (/双面/.test(work)) {
    duplex = /短边/.test(work) ? 'shortEdge' : 'longEdge'
    work = work.replace(/双面(?:打印)?/g, '').replace(/长边|短边/g, '')
  } else if (/单面/.test(work)) {
    work = work.replace(/单面(?:打印)?/g, '')
  }

  // explicit page selectors that need no numeric list parsing
  let pages: PrintJobRequest['pages'] = 'all'
  let selected = false
  if (/当前页|本页|这一页|这页/.test(work)) {
    if (!context.currentPage || context.currentPage < 1) {
      return fail('无法确定当前页，请先打开分页预览或说明具体页码。')
    }
    pages = [context.currentPage]
    selected = true
  } else if (/所有页|全部页|全部内容|整篇文档|整篇|全文|所有内容/.test(work)) {
    pages = 'all'
    selected = true
  } else {
    const first = /前\s*(\d+)\s*页/.exec(work)
    const last = /(?:最后|末尾|倒数)\s*(\d+)\s*页/.exec(work)
    if (first) {
      const n = Number(first[1])
      if (!Number.isInteger(n) || n < 1 || (context.pageCount !== undefined && n > context.pageCount)) {
        return fail(context.pageCount !== undefined ? `页码范围无效：文档只有 ${context.pageCount} 页。` : '页码无效。')
      }
      pages = Array.from({ length: n }, (_, i) => i + 1)
      selected = true
    } else if (last) {
      const n = Number(last[1])
      if (!context.pageCount) return fail('无法确定总页数，无法计算最后几页。')
      if (!Number.isInteger(n) || n < 1 || n > context.pageCount) {
        return fail(`页码范围无效：文档只有 ${context.pageCount} 页。`)
      }
      pages = Array.from({ length: n }, (_, i) => context.pageCount! - n + 1 + i)
      selected = true
    } else if (/(?:奇数|单数)页/.test(work)) {
      if (!context.pageCount) return fail('无法确定总页数，无法计算奇数页。')
      pages = Array.from({ length: context.pageCount }, (_, i) => i + 1).filter((n) => n % 2 === 1)
      selected = true
    } else if (/(?:偶数|双数)页/.test(work)) {
      if (!context.pageCount) return fail('无法确定总页数，无法计算偶数页。')
      pages = Array.from({ length: context.pageCount }, (_, i) => i + 1).filter((n) => n % 2 === 0)
      selected = true
    }
  }

  if (!selected) {
    // Ambiguous "打印2页": page 2 vs two pages. Explicit 第/紧邻/范围/list are clear.
    const pageWord = /(?:打印|列印|印)\s*(\d+)\s*页\s*$/.exec(work.trim())
    if (pageWord && !/第|前|最后|倒数|[，,、;；]|[-~～〜—–]|到|至/.test(work)) {
      const n = pageWord[1]!
      return ambiguous(
        `“打印${n}页”是指打印第 ${n} 页，还是打印前 ${n} 页？请说明“第${n}页”或“前${n}页”。`,
      )
    }
    const expression = work
      .replace(/请|麻烦|帮我|帮忙|给我|把|将|一起|一共|共|一下|出来|打印出来|列印|打印|印出来|页|页码|第|各|每页|每/g, '')
      .replace(/[，,、;；]/g, ',')
      .replace(/[到至]/g, '-')
      .replace(/[~～〜—–]/g, '-')
      .replace(/\s+/g, '')
    if (!expression) {
      pages = 'all'
    } else {
      const parsed = parseNumericPages(expression)
      if (!parsed) return null
      if (context.pageCount !== undefined && parsed.some((n) => n > context.pageCount!)) {
        return fail(`页码范围无效：文档只有 ${context.pageCount} 页。`)
      }
      pages = parsed
    }
  }

  if (Array.isArray(pages)) {
    if (pages.length === 0) return fail('没有选择任何打印页。')
    if (context.pageCount !== undefined && pages.some((n) => n > context.pageCount!)) {
      return fail(`页码范围无效：文档只有 ${context.pageCount} 页。`)
    }
  }

  const request: PrintJobRequest = {
    pages,
    copies,
    duplex,
    collate: true,
  }
  return { kind: 'request', request, explanation: describePrintRequest(request) }
}

/** Normalise the AI tool input (structured fields, or a natural page string). */
export function normalizePrintToolInput(
  input: Record<string, unknown>,
  context: PrintContext = {},
): PrintIntentResult {
  const rawPages = input.pages
  let pages: PrintJobRequest['pages'] = 'all'
  let parsedCopies: number | undefined
  let parsedDuplex: PrintDuplex | undefined
  if (Array.isArray(rawPages)) {
    const nums = rawPages.map(Number).filter((n) => Number.isInteger(n) && n >= 1)
    if (nums.length !== rawPages.length || nums.length === 0) {
      return { kind: 'error', error: 'pages 必须是 1 开始的页码数组。' }
    }
    pages = [...new Set(nums)].sort((a, b) => a - b)
  } else if (typeof rawPages === 'string' && rawPages.trim()) {
    const raw = rawPages.trim()
    if (/^(?:all|全部|所有页|全部页)$/i.test(raw)) {
      pages = 'all'
    } else {
      const parsed = parsePrintIntent('打印 ' + raw, context)
      if (!parsed) return { kind: 'error', error: `无法解析打印页码范围：${raw}` }
      if (parsed.kind === 'clarify') return { kind: 'error', error: parsed.question }
      if (parsed.kind === 'error') return parsed
      pages = parsed.request.pages ?? 'all'
      parsedCopies = parsed.request.copies
      parsedDuplex = parsed.request.duplex
    }
  } else if (rawPages !== undefined && rawPages !== null) {
    return { kind: 'error', error: 'pages 必须是页码数组或字符串。' }
  }
  const copies =
    typeof input.copies === 'number' || typeof input.copies === 'string'
      ? Number(input.copies)
      : (parsedCopies ?? 1)
  if (!Number.isInteger(copies) || copies < 1 || copies > 99) {
    return { kind: 'error', error: '打印份数必须是 1 到 99 之间的整数。' }
  }
  const duplex =
    input.duplex === 'longEdge' || input.duplex === 'shortEdge' || input.duplex === 'simplex'
      ? input.duplex
      : (parsedDuplex ?? 'simplex')
  if (Array.isArray(pages) && context.pageCount !== undefined && pages.some((n) => n > context.pageCount!)) {
    return { kind: 'error', error: `页码范围无效：文档只有 ${context.pageCount} 页。` }
  }
  const printer =
    typeof input.printer === 'string' && input.printer.trim() ? input.printer.trim() : undefined
  const request: PrintJobRequest = {
    pages,
    copies,
    duplex,
    collate: typeof input.collate === 'boolean' ? input.collate : true,
    ...(printer ? { printer } : {}),
    ...(input.systemDialog === true ? { systemDialog: true } : {}),
  }
  return { kind: 'request', request, explanation: describePrintRequest(request) }
}
