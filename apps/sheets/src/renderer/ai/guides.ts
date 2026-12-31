import writingGuide from './prompts/guides/writing.md?raw'
import formattingGuide from './prompts/guides/formatting.md?raw'
import layoutGuide from './prompts/guides/layout.md?raw'
import structureGuide from './prompts/guides/structure.md?raw'
import chartsGuide from './prompts/guides/charts.md?raw'
import dataGuide from './prompts/guides/data.md?raw'
import financialFormattingGuide from './prompts/guides/financial-formatting.md?raw'
import dataAttributionGuide from './prompts/guides/data-attribution.md?raw'
import tableGuide from './prompts/guides/table.md?raw'
import pivotGuide from './prompts/guides/pivot.md?raw'
import shapeImageGuide from './prompts/guides/shape-image.md?raw'
import workflowGuide from './prompts/guides/workflow.md?raw'
import operationsGuide from './prompts/guides/operations.md?raw'
import outputGuide from './prompts/guides/output.md?raw'
import disciplineGuide from './prompts/guides/discipline.md?raw'
import recognitionGuide from './prompts/guides/recognition.md?raw'

/**
 * On-demand prompt guides: the base system prompt stays small, the load_guide
 * tool's description carries this catalog (name + one-line summary), and the
 * model loads the domains it actually needs for the task at hand.
 */

export interface GuideEntry {
  readonly description: string
  readonly content: string
}

export const GUIDE_CATALOG: Readonly<Record<string, GuideEntry>> = {
  writing: {
    description: 'content writing: set_cell/set_formula/set_range/fill/copy/move, formulas, columns',
    content: writingGuide,
  },
  formatting: {
    description: 'format fields, number formats, table styles',
    content: formattingGuide,
  },
  layout: {
    description: 'sort, merge, row/col size & hide, freeze, page setup',
    content: layoutGuide,
  },
  structure: {
    description: 'row/column/sheet insert-delete-move-hide, protection, #REF!',
    content: structureGuide,
  },
  charts: {
    description: 'charts: add/edit charts (shape/image ops live in shape-image guide)',
    content: chartsGuide,
  },
  data: {
    description: 'filters, validation, conditional formats, names, notes, table queries/SQL/scripts',
    content: dataGuide,
  },
  'financial-formatting': {
    description: 'accounting formats: currency locale, negatives, indents, totals',
    content: financialFormattingGuide,
  },
  'data-attribution': {
    description: 'source citations for external data (Source column/footer/Sources sheet)',
    content: dataAttributionGuide,
  },
  table: {
    description: 'native tables: add/edit rows and columns',
    content: tableGuide,
  },
  pivot: {
    description: 'native pivot tables: add/refresh',
    content: pivotGuide,
  },
  'shape-image': {
    description: 'shapes/text boxes, SPARKLINE, embedded images',
    content: shapeImageGuide,
  },
  workflow: {
    description: 'full workflow, read rules, batching',
    content: workflowGuide,
  },
  operations: {
    description: 'operation classes and guide index',
    content: operationsGuide,
  },
  output: {
    description: 'create_document, print_document, find_replace',
    content: outputGuide,
  },
  discipline: {
    description: 'general discipline: sources, claims, formulas, bulk jobs',
    content: disciplineGuide,
  },
  recognition: {
    description: 'OCR/image/chart/transcript extraction: clean, structure, verify',
    content: recognitionGuide,
  },
}

export const GUIDE_NAMES = Object.keys(GUIDE_CATALOG)
/** Bounds for model-requested guide loading and active guide payloads. */
export const MAX_GUIDES_PER_LOAD = 4
export const MAX_ACTIVE_GUIDES = 6
export const MAX_ACTIVE_GUIDE_CHARS = 28000

/** Per-panel guide lifecycle state (independent across workbook panels/tabs). */
export interface SheetsPromptState {
  turnText: string
  loaded: Set<string>
  loadedTurn: Map<string, number>
  sessionTurn: number
  /** 0 = loaded guides stay for the session; >0 = active for this many following turns. */
  packTtlTurns: number
}

export function createSheetsPromptState(): SheetsPromptState {
  return {
    turnText: '',
    loaded: new Set(),
    loadedTurn: new Map(),
    sessionTurn: 0,
    packTtlTurns: 0,
  }
}

export const DEFAULT_SHEETS_PROMPT_STATE: SheetsPromptState = createSheetsPromptState()

export function setSheetsPackTtl(turns: number, state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): void {
  state.packTtlTurns = Math.max(0, Math.floor(turns))
}

/**
 * Deterministic, high-confidence guide signals. Matching at most two guides per
 * turn keeps automatic delivery compact; anything else stays behind load_guide.
 */
const GUIDE_SIGNALS: Readonly<Record<string, RegExp>> = {
  writing:
    /(?:写入|填写|填入|生成.*(?:数据|内容)|写.*公式|输入数据|set_formula|set_range|fill|write data|formula)/i,
  formatting:
    /(?:加粗|粗体|斜体|下划线|字体|字号|文字颜色|填充色|背景色|边框|对齐|数字格式|数值格式|百分比格式|小数位|千位分隔|表样式|format|bold|italic|font|number format|alignment|border|fill color)/i,
  layout:
    /(?:合并单元格|取消合并|排序|行高|列宽|隐藏.*(?:行|列)|冻结|页面设置|页边距|打印区域|分页|merge cells?|sort|row height|column width|freeze|page setup|margin)/i,
  structure:
    /(?:插入.*(?:行|列|工作表|sheet)|删除.*(?:行|列|工作表|sheet)|新增.*(?:行|列|工作表|sheet)|新建.*(?:行|列|工作表|sheet)|重命名.*(?:工作表|sheet)|移动.*(?:工作表|sheet)|隐藏.*(?:工作表|sheet)|保护(?:工作表|工作簿)|取消保护|insert (?:row|column|sheet)|delete (?:row|column|sheet)|add sheet|rename sheet|protect)/i,
  charts: /(?:图表|柱状图|折线图|饼图|条形图|散点图|雷达图|面积图|趋势线|chart|plot)/i,
  data:
    /(?:筛选|过滤|数据验证|下拉列表|条件格式|命名区域|名称管理器|批注|评论|SQL|query_sql|query_table|脚本|Python|分组汇总|分析数据|统计分析|filter|validation|conditional format|named range|comment|sql|script|analy)/i,
  'financial-formatting':
    /(?:会计格式|会计|货币格式|币种|货币符号|负数.*(?:红色|括号|负号)|千位分隔|accounting|currency|financial format)/i,
  'data-attribution':
    /(?:数据来源|来源说明|标注来源|来源列|出处|source column|data attribution|cite source)/i,
  table:
    /(?:原生表格|套用表格|表格样式|表格行|表格列|结构化引用|excel table|structured reference)/i,
  pivot: /(?:数据透视|透视表|pivot)/i,
  'shape-image':
    /(?:形状|文本框|插入图片|添加图片|图片|照片|迷你图|sparkline|shape|text box|image|picture)/i,
  workflow:
    /(?:批量|整本|整个工作簿|多步|分步|逐步|先.*然后|workflow|batch|whole workbook)/i,
  operations:
    /(?:操作列表|有哪些操作|支持哪些操作|operations? overview|supported operations|what operations)/i,
  output:
    /(?:打印|导出|另存|创建.*(?:xlsx|csv|docx|pdf|文件)|新文件|print|export|create.*(?:file|document))/i,
  discipline:
    /(?:不要编造|禁止编造|验证结果|检查公式错误|#REF!|#DIV\/0!|#VALUE!|discipline|fabricate|verify results)/i,
  recognition:
    /(?:OCR|识别.*(?:图片|表格|图表)|图片识别|转录|提取.*(?:图片|图表|截图)|识别.*(?:文字|数据)|recognition|transcript|extract.*(?:image|chart|table))/i,
}

export function guideCatalogSummary(): string {
  return Object.entries(GUIDE_CATALOG)
    .map(([name, entry]) => `${name} — ${entry.description}`)
    .join('; ')
}

function packActive(name: string, state: SheetsPromptState): boolean {
  if (!state.loaded.has(name)) return false
  if (state.packTtlTurns <= 0) return true
  const since = state.loadedTurn.get(name)
  return since !== undefined && state.sessionTurn - since <= state.packTtlTurns
}

function guideChars(name: string): number {
  return GUIDE_CATALOG[name]?.content.trim().length ?? 0
}

export function loadGuides(
  names: readonly string[],
  state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE,
): { ok: true; content: string } | { ok: false; error: string } {
  const unique = [...new Set(names)]
  if (unique.length > MAX_GUIDES_PER_LOAD) {
    return {
      ok: false,
      error: `At most ${MAX_GUIDES_PER_LOAD} guides can be loaded at once.`,
    }
  }
  const unknown = unique.filter((name) => !GUIDE_CATALOG[name])
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown guide(s): ${unknown.join(', ')}. Available: ${GUIDE_NAMES.join(', ')}`,
    }
  }
  const activeNames = loadedGuideNames(state)
  const activeSet = new Set(activeNames)
  const additions = unique.filter((name) => !activeSet.has(name))
  if (activeNames.length + additions.length > MAX_ACTIVE_GUIDES) {
    return {
      ok: false,
      error: `At most ${MAX_ACTIVE_GUIDES} guides can be active at once; wait for older guides to expire or reset the chat.`,
    }
  }
  const currentChars = activeNames.reduce((total, name) => total + guideChars(name), 0)
  const addedChars = additions.reduce((total, name) => total + guideChars(name), 0)
  if (currentChars + addedChars > MAX_ACTIVE_GUIDE_CHARS) {
    return {
      ok: false,
      error: 'The requested guides would exceed the active guide size budget; use fewer guides or wait for older guides to expire.',
    }
  }
  for (const name of unique) {
    state.loaded.add(name)
    state.loadedTurn.set(name, state.sessionTurn)
  }
  const content = unique.map((name) => GUIDE_CATALOG[name]!.content.trim()).join('\n\n---\n\n')
  return { ok: true, content }
}

export function loadedGuideNames(state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): string[] {
  return GUIDE_NAMES.filter((name) => packActive(name, state))
}

export function loadedGuidesNote(state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): string {
  const names = loadedGuideNames(state)
  if (names.length === 0) return ''
  return `<loaded-guides>${names.join(', ')} (rules loaded earlier; call load_guide if needed)</loaded-guides>`
}

/**
 * Add high-confidence keyword guides to the active set. Existing active guides
 * are left alone and the newly matched set is capped at two per turn.
 */
export function activateMatchedGuides(
  text: string,
  state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE,
): string[] {
  const matched: string[] = []
  if (text.trim()) {
    const activeNames = loadedGuideNames(state)
    let activeChars = activeNames.reduce((total, name) => total + guideChars(name), 0)
    for (const name of GUIDE_NAMES) {
      if (matched.length >= 2) break
      if (activeNames.length >= MAX_ACTIVE_GUIDES) break
      if (packActive(name, state)) continue
      const pattern = GUIDE_SIGNALS[name]
      if (!pattern || !pattern.test(text)) continue
      const size = guideChars(name)
      if (activeChars + size > MAX_ACTIVE_GUIDE_CHARS) continue
      matched.push(name)
      activeNames.push(name)
      activeChars += size
    }
  }
  for (const name of matched) {
    state.loaded.add(name)
    state.loadedTurn.set(name, state.sessionTurn)
  }
  return matched
}

/**
 * Request-only guide blocks for this turn: active auto-matched/loaded guides
 * are re-sent with every request while their TTL lasts, so later context
 * compaction or tool-receipt folding cannot silently drop their rules.
 */
export function guidesForTurn(
  text: string,
  state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE,
): string {
  activateMatchedGuides(text, state)
  return loadedGuideNames(state)
    .map((name) => {
      const body = GUIDE_CATALOG[name]?.content.trim()
      return body ? `<capability-guide id="${name}">\n${body}\n</capability-guide>` : ''
    })
    .filter(Boolean)
    .join('\n\n')
}

export function resetSheetsGuides(state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): void {
  state.loaded.clear()
  state.loadedTurn.clear()
  state.sessionTurn = 0
  state.turnText = ''
}

export function resetLoadedGuides(state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): void {
  resetSheetsGuides(state)
}
