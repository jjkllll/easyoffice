import type { CellScalar } from '@easyoffice/xlsx-gateway/domain/workbook.types'

export interface AnalysisOutput {
  /** Target worksheet name; default 'Analysis'. Created when missing unless createSheet=false. */
  sheetName?: string
  /** Top-left target cell, default A1. */
  cell?: string
  /** Create the target sheet when it does not exist (default true). */
  createSheet?: boolean
  /** Optional chart created after the result values are written. */
  chart?: AnalysisChartOutput
  /** Optional table styling applied in the same batch as the written values. */
  style?: AnalysisStyleOutput
}

export interface AnalysisStyleOutput {
  /** Bold the header row (default true). */
  headerBold?: boolean
  /** Header fill colour (#RRGGBB); default #D6E4F0. */
  headerFillColor?: string
  /** Optional number format applied to numeric data columns. */
  numberFormat?: string
  /** Freeze rows through the header row (default false). */
  freezeHeader?: boolean
  /** Size columns from their content (default true). */
  autoWidth?: boolean
}

export interface AnalysisCellPosition {
  row: number
  column: number
}

function a1At(row: number, column: number): string {
  let label = ''
  let n = column
  while (n >= 0) {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  }
  return label + (row + 1)
}

/** Formatting/layout operations for a written result table (same batch as set_range). */
export function buildAnalysisStyleOps(input: {
  sheetId: string
  position: AnalysisCellPosition
  values: CellScalar[][]
  style: AnalysisStyleOutput
}): { ok: true; ops: Array<Record<string, unknown>> } | { ok: false; error: string } {
  const { sheetId, position, values, style } = input
  const width = values[0]?.length ?? 0
  if (width === 0) return { ok: true, ops: [] }
  if (style.headerFillColor !== undefined && typeof style.headerFillColor !== 'string') {
    return { ok: false, error: 'style.headerFillColor must be a #RRGGBB colour.' }
  }
  if (style.numberFormat !== undefined && typeof style.numberFormat !== 'string') {
    return { ok: false, error: 'style.numberFormat must be a string.' }
  }
  const fill = style.headerFillColor?.trim() || '#D6E4F0'
  if (!/^#[0-9a-fA-F]{6}$/.test(fill)) {
    return { ok: false, error: 'style.headerFillColor must be a #RRGGBB colour.' }
  }
  const ops: Array<Record<string, unknown>> = []
  const numberFormat = style.numberFormat?.trim()
  const headerRange = a1At(position.row, position.column) + ':' + a1At(position.row, position.column + width - 1)
  ops.push({
    op: 'format_range',
    sheetId,
    range: headerRange,
    format: { bold: style.headerBold !== false, fillColor: fill },
  })
  for (let column = 0; column < width; column += 1) {
    const hasNumeric = values.slice(1).some((row) => typeof row[column] === 'number')
    if (!hasNumeric) continue
    const range =
      a1At(position.row + 1, position.column + column) +
      ':' +
      a1At(position.row + values.length - 1, position.column + column)
    if (range.includes(':')) {
      ops.push({
        op: 'format_range',
        sheetId,
        range,
        format: {
          horizontalAlign: 'right',
          ...(numberFormat ? { numberFormat } : {}),
        },
      })
    }
  }
  if (style.freezeHeader === true) {
    ops.push({ op: 'set_freeze', sheetId, rows: position.row + 1, columns: 0 })
  }
  if (style.autoWidth !== false) {
    for (let column = 0; column < width; column += 1) {
      let longest = 0
      for (const row of values) {
        const text = row[column] === null || row[column] === undefined ? '' : String(row[column])
        longest = Math.max(longest, text.length)
      }
      const widthPx = Math.min(400, Math.max(80, longest * 7 + 24))
      ops.push({
        op: 'set_col_width',
        sheetId,
        column: a1At(0, position.column + column).replace(/\d+$/, ''),
        widthPx,
      })
    }
  }
  return { ok: true, ops }
}

export type AnalysisChartType =
  | 'column'
  | 'bar'
  | 'line'
  | 'area'
  | 'pie'
  | 'doughnut'
  | 'scatter'
  | 'radar'
  | 'combo'

export interface AnalysisChartOutput {
  type: AnalysisChartType
  /** Meaningful title including units when applicable; defaults to 'Analysis result'. */
  title?: string
  /** Optional top-left of the chart frame; defaults to two columns right of the table. */
  anchorCell?: string
  /** 2-13 column letters (category column first, then numeric series); defaults to the first two columns. */
  columns?: string[]
}

export interface AnalysisResultTable {
  columns: string[]
  rows: unknown[][]
}

function toCellScalar(value: unknown): CellScalar {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  try {
    return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item)) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Result table -> 2D cell matrix with a header row, safe primitives only. */
export function analysisTableMatrix(table: AnalysisResultTable): CellScalar[][] {
  const columns = Array.isArray(table.columns) ? table.columns : []
  const sourceRows = Array.isArray(table.rows) ? table.rows : []
  const width = Math.max(
    1,
    columns.length,
    ...sourceRows.map((row) => (Array.isArray(row) ? row.length : 0)),
  )
  const header: CellScalar[] = Array.from({ length: width }, (_, index) => String(columns[index] ?? 'col_' + (index + 1)))
  const rows: CellScalar[][] = []
  for (const row of sourceRows.slice(0, 200)) {
    rows.push(
      Array.from({ length: width }, (_, index) =>
        toCellScalar(Array.isArray(row) ? row[index] : undefined),
      ),
    )
  }
  return [header, ...rows]
}

/**
 * Operations that write a result table as static values.
 * set_range treats strings starting with '=' as formulas, so every such string
 * is written through set_cell after the range write: analysis output is data
 * (a label or text value), never a live formula. Columns are chunked to the
 * set_range limit of 100 cells per row (the header is included in the matrix).
 */
export function buildAnalysisWriteOps(input: {
  sheetId: string
  position: AnalysisCellPosition
  values: CellScalar[][]
}): Array<Record<string, unknown>> {
  const { sheetId, position, values } = input
  const width = values[0]?.length ?? 0
  if (width === 0) return []
  const ops: Array<Record<string, unknown>> = []
  const chunkSize = 100
  for (let start = 0; start < width; start += chunkSize) {
    const chunk = values.map((row) =>
      row
        .slice(start, start + chunkSize)
        .map((value) => (typeof value === 'string' && value.startsWith('=') ? null : value)),
    )
    ops.push({
      op: 'set_range',
      sheetId,
      start: a1At(position.row, position.column + start),
      values: chunk,
    })
  }
  values.forEach((row, rowOffset) => {
    row.forEach((value, columnOffset) => {
      if (typeof value === 'string' && value.startsWith('=')) {
        ops.push({
          op: 'set_cell',
          sheetId,
          address: a1At(position.row + rowOffset, position.column + columnOffset),
          value,
        })
      }
    })
  })
  return ops
}

/** Result cells (header and "=" literal overrides included) accepted by one output write-back. */
export const MAX_ANALYSIS_WRITE_CELLS = 200_000

/**
 * Split a static-value write into batches that stay inside the gateway's
 * per-request expanded-cell cap. Each batch is one undo step. trailingOps
 * (table styles) are appended to the last batch so they run after every value.
 */
export function buildAnalysisWriteBatches(input: {
  sheetId: string
  position: AnalysisCellPosition
  values: CellScalar[][]
  maxExpandedCells?: number
  trailingOps?: Array<Record<string, unknown>>
}): Array<Array<Record<string, unknown>>> {
  const { sheetId, position, values } = input
  const limit = Math.max(2, Math.floor(input.maxExpandedCells ?? 2000))
  const width = values[0]?.length ?? 0
  const batches: Array<Array<Record<string, unknown>>> = []
  if (width > 0) {
    // A worst-case cell (text starting with "=") costs two expanded edits, so
    // cap the column chunk at half the batch budget where needed.
    const maxChunkWidth = Math.min(100, Math.max(1, Math.floor(limit / 2)))
    for (let chunkStart = 0; chunkStart < width; chunkStart += maxChunkWidth) {
      const chunkWidth = Math.min(maxChunkWidth, width - chunkStart)
      let rowStart = 0
      while (rowStart < values.length) {
        let rowEnd = rowStart
        let literalCount = 0
        while (rowEnd < values.length) {
          const row = values[rowEnd]!
          let addLiteral = 0
          for (let column = chunkStart; column < chunkStart + chunkWidth; column += 1) {
            const value = row[column]
            if (typeof value === 'string' && value.startsWith('=')) addLiteral += 1
          }
          const nextLiteral = literalCount + addLiteral
          const nextCells = (rowEnd - rowStart + 1) * chunkWidth + nextLiteral
          if (nextCells > limit) {
            if (rowEnd === rowStart) {
              throw new Error('A single result row exceeds the analysis write batch limit.')
            }
            break
          }
          literalCount = nextLiteral
          rowEnd += 1
        }
        const band = values
          .slice(rowStart, rowEnd)
          .map((row) => row.slice(chunkStart, chunkStart + chunkWidth))
        batches.push(
          buildAnalysisWriteOps({
            sheetId,
            position: {
              row: position.row + rowStart,
              column: position.column + chunkStart,
            },
            values: band,
          }),
        )
        rowStart = rowEnd
      }
    }
  }
  const trailing = input.trailingOps ?? []
  if (trailing.length > 0) {
    if (batches.length === 0) batches.push([])
    batches[batches.length - 1]!.push(...trailing)
  }
  return batches
}

export function formatAnalysisWriteSummary(
  output: AnalysisOutput,
  rows: number,
  cols: number,
  createdSheet: boolean,
  batches = 1,
): string {
  const sheet = output.sheetName?.trim() || 'Analysis'
  const cell = output.cell?.trim()?.toUpperCase() || 'A1'
  const note = createdSheet
    ? batches > 1
      ? ' (new sheet created; undo needs one step for the sheet and one for each of the ' +
        batches +
        ' written-value batches).'
      : ' (new sheet created; undo needs one step for the sheet and one for the written values).'
    : batches > 1
      ? ' (values written in ' + batches + ' batches; each batch is a separate undo step).'
      : ' (values only; one undo step).'
  return 'Wrote analysis result (' + rows + ' data rows x ' + cols + ' columns) to sheet "' + sheet + '" at ' + cell + note
}

export function formatAnalysisChartSummary(
  chart: AnalysisChartOutput,
  dataRange: string,
  sheetName: string,
): string {
  return 'Added ' + chart.type + ' chart "' + (chart.title?.trim() || 'Analysis result') +
    '" over ' + dataRange + ' on sheet "' + sheetName + '" (separate undo step).'
}
