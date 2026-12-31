import { describe, expect, it } from 'vitest'
import { getSheetsTurnText, planSheetsContext, setSheetsTurnText } from '../src/renderer/ai/context-plan'

const base = {
  text: '',
  hasSelection: true,
  hasCharts: true,
  hasMerges: true,
  hasKnownCells: true,
  hasLoadedViewport: true,
  streaming: false,
  multiSheet: true,
}

describe('Sheets context planner', () => {
  it('defaults to core workbook context and adds only task-relevant sections', () => {
    const plain = planSheetsContext(base)
    expect(plain.options).toEqual({
      includeOtherSheets: false,
      includeCharts: false,
      includeMerges: false,
      includeKnownAddresses: false,
      includeLoadedViewport: false,
      includeStreamingDetail: false,
    })
    expect(planSheetsContext({ ...base, text: '把字体改成红色' }).options).toEqual(plain.options)
  })

  it('enables the matching optional section for explicit tasks', () => {
    expect(planSheetsContext({ ...base, text: '给数据加一个柱状图' }).options.includeCharts).toBe(true)
    expect(planSheetsContext({ ...base, text: '取消合并单元格' }).options.includeMerges).toBe(true)
    expect(planSheetsContext({ ...base, text: '移动工作簿中的其他 sheet' }).options.includeOtherSheets).toBe(true)
    expect(planSheetsContext({ ...base, text: '列出所有非空单元格地址' }).options.includeKnownAddresses).toBe(true)
    expect(planSheetsContext({ ...base, text: '当前视图里能看到哪些数据' }).options.includeLoadedViewport).toBe(true)
  })

  it('keeps large-file detail only for file-wide tasks and always shows a compact warning', () => {
    const simple = planSheetsContext({ ...base, streaming: true, text: '把字体改成红色' })
    expect(simple.options.includeStreamingDetail).toBe(false)
    const fileTask = planSheetsContext({ ...base, streaming: true, text: '筛选并提取数据到新表' })
    expect(fileTask.options.includeStreamingDetail).toBe(true)
  })

  it('tracks the current turn text', () => {
    setSheetsTurnText('把表头加粗')
    expect(getSheetsTurnText()).toBe('把表头加粗')
    setSheetsTurnText('')
    expect(getSheetsTurnText()).toBe('')
  })
})