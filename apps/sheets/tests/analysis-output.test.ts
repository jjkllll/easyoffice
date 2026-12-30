import { describe, expect, it } from 'vitest'
import {
  analysisTableMatrix,
  buildAnalysisStyleOps,
  buildAnalysisWriteBatches,
  buildAnalysisWriteOps,
  formatAnalysisChartSummary,
  formatAnalysisWriteSummary,
} from '../src/renderer/ai/analysis-output'
import {
  expandToPrimitiveOps,
  workbookCommandBatchSchema,
} from '@easyoffice/xlsx-gateway/domain/workbook-dsl'

describe('analysisTableMatrix', () => {
  it('builds a rectangular header + data matrix with safe cell values', () => {
    expect(analysisTableMatrix({ columns: ['Region', 'total'], rows: [['East', 350], [null, 0], ['West', Number.NaN]] })).toEqual([
      ['Region', 'total'],
      ['East', 350],
      [null, 0],
      ['West', null],
    ])
  })

  it('normalizes objects and pads short rows/blank columns', () => {
    const matrix = analysisTableMatrix({ columns: ['a', 'b'], rows: [[{ x: 1 }]] })
    expect(matrix[0]).toEqual(['a', 'b'])
    expect(matrix[1]![0]).toBe('{"x":1}')
    expect(matrix[1]![1]).toBeNull()
    expect(analysisTableMatrix({ columns: [], rows: [] })[0]).toEqual(['col_1'])
  })

  it('keeps data columns that have no declared column name', () => {
    const matrix = analysisTableMatrix({ columns: ['a'], rows: [[1, 2, 3]] })
    expect(matrix).toEqual([
      ['a', 'col_2', 'col_3'],
      [1, 2, 3],
    ])
  })
})

describe('formatAnalysisWriteSummary', () => {
  it('states target sheet/cell and undo steps', () => {
    expect(formatAnalysisWriteSummary({ sheetName: 'Summary', cell: 'B2' }, 4, 3, false)).toContain('Wrote analysis result (4 data rows x 3 columns) to sheet "Summary" at B2')
    expect(formatAnalysisWriteSummary({}, 1, 1, true)).toContain('new sheet created')
    expect(formatAnalysisWriteSummary({ sheetName: 'S' }, 1, 1, false)).toContain('one undo step')
    expect(formatAnalysisWriteSummary({ sheetName: 'S' }, 2, 3, false, 3)).toContain('3 batches')
    expect(formatAnalysisWriteSummary({ sheetName: 'S' }, 2, 3, true, 3)).toContain('each of the 3 written-value batches')
  })

  it('describes the created chart and its data range', () => {
    expect(formatAnalysisChartSummary({ type: 'column', title: 'Sales (USD)' }, 'A1:B5', 'Summary')).toContain('Added column chart "Sales (USD)" over A1:B5 on sheet "Summary"')
  })
})

describe('buildAnalysisStyleOps', () => {
  it('styles header, numeric columns, freeze row and column widths', () => {
    const outcome = buildAnalysisStyleOps({
      sheetId: 's1',
      position: { row: 0, column: 0 },
      values: [['Region', 'total'], ['East', 350], ['West', 450]],
      style: { numberFormat: '#,##0.00', freezeHeader: true },
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.ops).toEqual(expect.arrayContaining([
      { op: 'format_range', sheetId: 's1', range: 'A1:B1', format: { bold: true, fillColor: '#D6E4F0' } },
      { op: 'format_range', sheetId: 's1', range: 'B2:B3', format: { horizontalAlign: 'right', numberFormat: '#,##0.00' } },
      { op: 'set_freeze', sheetId: 's1', rows: 1, columns: 0 },
      expect.objectContaining({ op: 'set_col_width', sheetId: 's1', column: 'A' }),
      expect.objectContaining({ op: 'set_col_width', sheetId: 's1', column: 'B' }),
    ]))
  })

  it('rejects invalid colours and can disable width', () => {
    const bad = buildAnalysisStyleOps({
      sheetId: 's1',
      position: { row: 0, column: 0 },
      values: [['A'], [1]],
      style: { headerFillColor: 'blue' },
    })
    expect(bad.ok).toBe(false)
    const plain = buildAnalysisStyleOps({
      sheetId: 's1',
      position: { row: 2, column: 1 },
      values: [['A', 'B'], [1, 'x']],
      style: { autoWidth: false, headerBold: false },
    })
    expect(plain.ok).toBe(true)
    if (plain.ok) {
      expect(plain.ops.some((op) => op.op === 'set_col_width')).toBe(false)
      expect(plain.ops[0]).toMatchObject({ op: 'format_range', range: 'B3:C3', format: { bold: false } })
    }
  })
})

describe('buildAnalysisWriteOps', () => {
  it('writes formula-looking text as literals after the range write', () => {
    const ops = buildAnalysisWriteOps({
      sheetId: 's1',
      position: { row: 0, column: 0 },
      values: [
        ['label', '=SUM(A1:A2)'],
        ['=1+1', 5],
      ],
    })
    const ranges = ops.filter((op) => op.op === 'set_range')
    expect(ranges).toHaveLength(1)
    expect(ranges[0]).toMatchObject({
      sheetId: 's1',
      start: 'A1',
      values: [
        ['label', null],
        [null, 5],
      ],
    })
    expect(ops.filter((op) => op.op === 'set_cell')).toEqual([
      { op: 'set_cell', sheetId: 's1', address: 'B1', value: '=SUM(A1:A2)' },
      { op: 'set_cell', sheetId: 's1', address: 'A2', value: '=1+1' },
    ])
  })

  it('chunks more than 100 result columns into set_range batches', () => {
    const width = 205
    const values = [Array.from({ length: width }, (_, index) => 'h' + index)]
    const ops = buildAnalysisWriteOps({ sheetId: 's1', position: { row: 2, column: 1 }, values })
    const ranges = ops.filter((op) => op.op === 'set_range') as Array<Record<string, unknown>>
    expect(ranges.map((range) => (range.values as unknown[][]).length)).toEqual([1, 1, 1])
    const widths = ranges.map((range) => ((range.values as unknown[][])[0] ?? []).length)
    expect(widths).toEqual([100, 100, 5])
    expect(ranges.map((range) => range.start)).toEqual(['B3', 'CX3', 'GT3'])
  })

  it('expands through the workbook DSL without creating formulas for "=" text', () => {
    const operations = buildAnalysisWriteOps({
      sheetId: 's1',
      position: { row: 0, column: 0 },
      values: [
        ['label', '=SUM(A1:A2)'],
        ['=1+1', 5],
      ],
    })
    const batch = workbookCommandBatchSchema.parse({
      dslVersion: 1,
      transactionId: 'analysis-test',
      baseRevision: 0,
      summary: 'write analysis result',
      operations,
    })
    const expanded = expandToPrimitiveOps(batch.operations)
    expect(expanded.some((op) => op.op === 'set_formula')).toBe(false)
    expect(
      expanded.filter((op) => op.op === 'set_cell' && op.value === '=1+1'),
    ).toEqual([expect.objectContaining({ sheetId: 's1', address: 'A2', value: '=1+1' })])
  })
})

function expandedCellCount(batch: Array<Record<string, unknown>>): number {
  let count = 0
  for (const op of batch) {
    if (op.op === 'set_range') {
      const values = op.values as unknown[][]
      count += values.length * (values[0]?.length ?? 0)
    } else if (op.op === 'set_cell') {
      count += 1
    }
  }
  return count
}

describe('buildAnalysisWriteBatches', () => {
  it('splits a 201 x 16 result into batches within the 2,000-cell expansion cap and styles the last batch', () => {
    const values = Array.from({ length: 201 }, (_, row) =>
      Array.from({ length: 16 }, (_, column) => (column === 0 ? 'row' + row : row * column)),
    )
    const styleOp = { op: 'set_freeze', sheetId: 's1', rows: 1, columns: 0 }
    const batches = buildAnalysisWriteBatches({
      sheetId: 's1',
      position: { row: 2, column: 1 },
      values,
      maxExpandedCells: 2000,
      trailingOps: [styleOp],
    })
    expect(batches.length).toBe(2)
    for (const batch of batches) expect(expandedCellCount(batch)).toBeLessThanOrEqual(2000)
    expect(batches[0]).not.toContainEqual(styleOp)
    expect(batches.at(-1)).toContainEqual(styleOp)
    expect(batches.flat().filter((op) => op.op === 'set_range').map((op) => op.start)).toEqual([
      'B3',
      'B128',
    ])
  })

  it('counts "=" literal overrides against the batch budget', () => {
    const values = Array.from({ length: 200 }, () =>
      Array.from({ length: 20 }, () => '=literal'),
    )
    const batches = buildAnalysisWriteBatches({
      sheetId: 's1',
      position: { row: 0, column: 0 },
      values,
      maxExpandedCells: 2000,
    })
    expect(batches.length).toBe(4)
    for (const batch of batches) expect(expandedCellCount(batch)).toBeLessThanOrEqual(2000)
    const literals = batches.flat().filter((op) => op.op === 'set_cell')
    expect(literals).toHaveLength(200 * 20)
    expect(literals[0]).toMatchObject({ address: 'A1', value: '=literal' })
    expect(literals.at(-1)).toMatchObject({ address: 'T200', value: '=literal' })
  })
})
