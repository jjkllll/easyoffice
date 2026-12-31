/**
 * Deterministic Sheets context planner. Chooses which optional workbook
 * sections go into this run's request-only context; core tools and the full
 * get_workbook_context tool always remain available.
 */
import type { WorkbookContextOptions } from './tools'
import { DEFAULT_SHEETS_PROMPT_STATE, type SheetsPromptState } from './guides'

export function setSheetsTurnText(
  text: string,
  state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE,
): void {
  state.turnText = text
  state.sessionTurn += 1
}

export function getSheetsTurnText(state: SheetsPromptState = DEFAULT_SHEETS_PROMPT_STATE): string {
  return state.turnText
}

export interface SheetsContextSignals {
  text: string
  hasSelection: boolean
  hasCharts: boolean
  hasMerges: boolean
  hasKnownCells: boolean
  hasLoadedViewport: boolean
  streaming: boolean
  multiSheet: boolean
}

export interface SheetsContextPlan {
  options: WorkbookContextOptions
  reason: string
}

const CHARTS = /(?:图表|柱状图|折线图|饼图|条形图|组合图|趋势线|chart|plot)/i
const MERGES = /(?:合并单元格|取消合并|拆分单元格|合并区域|merged?\s*cells?|merge)/i
const OTHER_SHEETS = /(?:其他|其它|别的|另一个|所有.*(?:sheet|工作表|表)|多个?工作表|跨表|跨\s*sheet|工作表.*(?:列表|都有)|sheet.?标签|标签页|移动.*表|复制.*表|新建.*表|新增.*表|合并.*工作簿)/i
const KNOWN_CELLS = /(?:空单元格|非空|已知.*单元格|known cells|哪些.*单元格|find_cells|find cells|定位.*单元格)/i
const VIEWPORT = /(?:当前视图|可见区域|视口|viewport|当前屏幕|滚动)/i
const STREAMING_WORK = /(?:大文件|流式|streaming|筛选|排序|复制|提取|拆分|公式|修改|删除|插入|分析|汇总|查询|导入|编辑|写入|filter|sort|copy|extract|formula|edit|analysis)/i

export function planSheetsContext(signals: SheetsContextSignals): SheetsContextPlan {
  const text = signals.text.trim()
  const charts = signals.hasCharts && CHARTS.test(text)
  const merges = signals.hasMerges && MERGES.test(text)
  const otherSheets = signals.multiSheet && OTHER_SHEETS.test(text)
  const known = signals.hasKnownCells && KNOWN_CELLS.test(text)
  const viewport = signals.hasLoadedViewport && VIEWPORT.test(text)
  // Keep the full large-file restrictions when the task may touch the file;
  // otherwise a compact warning plus get_workbook_context/load_guide remains.
  const streamingDetail = signals.streaming && STREAMING_WORK.test(text)
  return {
    options: {
      includeOtherSheets: otherSheets,
      includeCharts: charts,
      includeMerges: merges,
      includeKnownAddresses: known,
      includeLoadedViewport: viewport,
      includeStreamingDetail: streamingDetail,
    },
    reason: [
      otherSheets ? 'other-sheets' : '',
      charts ? 'charts' : '',
      merges ? 'merges' : '',
      known ? 'known-cells' : '',
      viewport ? 'viewport' : '',
      streamingDetail ? 'streaming-detail' : '',
    ]
      .filter(Boolean)
      .join('+') || 'core-workbook-context',
  }
}
