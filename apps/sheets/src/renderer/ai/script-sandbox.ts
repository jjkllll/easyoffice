import { columnLabel, parseRange, rangeCellCount } from '@easyoffice/xlsx-gateway/domain/cell-address'
import type { CellScalar } from '@easyoffice/xlsx-gateway/domain/workbook.types'
import { scanWorkbookRange } from './aggregate-range'
import { runScriptInWorker, type ScriptTableData } from './script-worker'
import type { WorkbookReadContext } from './workbook-readers'
import type { AnalysisOutput, AnalysisResultTable } from './analysis-output'

export const MAX_SCRIPT_ROWS = 200
export const DEFAULT_SCRIPT_ROWS = 50
export const MAX_SCRIPT_TABLES = 6
export const MAX_SCRIPT_CELLS = 300_000
export const MAX_SCRIPT_CHARS = 20_000
export const SCRIPT_TIMEOUT_MS = 10_000

export interface ScriptTableSource {
  name?: string
  range: string
  sheetId?: string
  headerRow?: boolean
  includeHiddenRows?: boolean
}

export interface ScriptToolInput {
  script: string
  range?: string
  sheetId?: string
  headerRow?: boolean
  includeHiddenRows?: boolean
  tables?: ScriptTableSource[]
  limit?: number
  /** optional write-back target for the result table */
  output?: AnalysisOutput
}

export interface ScriptTableMeta {
  name: string
  rows: number
  columns: string[]
  hiddenRowsSkipped: number
  blankRowsSkipped: number
  withheldCells: number
}

export interface ScriptSuccess {
  ok: true
  output: string
  summary: string
  rowCount: number
  truncated: boolean
  tables: ScriptTableMeta[]
  table?: AnalysisResultTable
  /** true when the optional output write-back applied to the workbook */
  written?: boolean
}

export interface ScriptFailure {
  ok: false
  error: string
}

export type ScriptResult = ScriptSuccess | ScriptFailure

export interface NormalizedScriptResult {
  columns: string[]
  rows: unknown[][]
  truncated: boolean
}

function normalizeHeaderNames(headers: readonly string[]): string[] {
  const used = new Set<string>()
  return headers.map((raw, index) => {
    const base = raw.trim().replace(/\s+/g, ' ') || 'col_' + (index + 1)
    let name = base
    let suffix = 2
    while (used.has(name.toLowerCase())) name = base + '_' + suffix++
    used.add(name.toLowerCase())
    return name
  })
}

export interface BuiltScriptTable {
  name: string
  data: ScriptTableData
  meta: ScriptTableMeta
}

async function readScriptTable(
  ctx: WorkbookReadContext,
  source: ScriptTableSource,
  name: string,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean },
): Promise<{ ok: true; built: BuiltScriptTable } | { ok: false; error: string }> {
  const rangeLabel = String(source.range ?? '').trim().toUpperCase()
  if (!rangeLabel) return { ok: false, error: 'Every table needs a non-empty range.' }
  let bounds
  try {
    bounds = parseRange(rangeLabel)
  } catch {
    return { ok: false, error: 'Cannot parse range for table ' + name + ': ' + source.range }
  }
  if (rangeCellCount(bounds) > MAX_SCRIPT_CELLS) {
    return { ok: false, error: 'Table ' + name + ' range exceeds ' + MAX_SCRIPT_CELLS.toLocaleString('en-US') + ' cells; narrow the range.' }
  }
  const headerEnabled = source.headerRow !== false
  if (headerEnabled && bounds.endRow <= bounds.startRow) {
    return { ok: false, error: 'Table ' + name + ' needs a header row and at least one data row (or set headerRow=false).' }
  }
  const activeSheetId = ctx.univerRef.current?.univerAPI.getActiveWorkbook()?.getActiveSheet()?.getSheetId()
  const targetSheetId = source.sheetId ?? activeSheetId
  const visibility = targetSheetId && options.isRowVisible ? (row: number) => options.isRowVisible!(targetSheetId, row) : undefined
  const scanOpts = visibility ? { isRowVisible: visibility } : {}
  const width = bounds.endColumn - bounds.startColumn + 1
  const letters = Array.from({ length: width }, (_, offset) => columnLabel(bounds.startColumn + offset))
  let headers: string[] = letters
  if (headerEnabled) {
    let scanned: string[] = []
    const headerScan = await scanWorkbookRange(
      ctx,
      targetSheetId,
      { ...bounds, endRow: bounds.startRow },
      scanOpts,
      (row) => {
        scanned = row.values.map((value) =>
          value === undefined || value === null ? '' : String(value).trim(),
        )
      },
    )
    if (!headerScan.ok) return { ok: false, error: headerScan.error }
    headers = scanned
  }
  const names = normalizeHeaderNames(headers)
  const columnValues: Array<Array<CellScalar | undefined>> = names.map(() => [])
  const dataBounds = headerEnabled ? { ...bounds, startRow: bounds.startRow + 1 } : bounds
  const includeHiddenRows = source.includeHiddenRows === true
  let rows = 0
  let hiddenRowsSkipped = 0
  let blankRowsSkipped = 0
  let withheldCells = 0
  const scan = await scanWorkbookRange(ctx, targetSheetId, dataBounds, scanOpts, (row) => {
    if (row.hidden && !includeHiddenRows) { hiddenRowsSkipped += 1; return }
    for (const value of row.values) if (value === undefined) withheldCells += 1
    if (!row.values.some((value) => value !== undefined && value !== null && value !== '')) {
      blankRowsSkipped += 1
      return
    }
    rows += 1
    row.values.forEach((value, index) => columnValues[index]!.push(value))
  })
  if (!scan.ok) return { ok: false, error: scan.error }
  const dataRows: Array<Array<CellScalar | null>> = []
  for (let row = 0; row < rows; row += 1) {
    dataRows.push(columnValues.map((values) => values[row] ?? null))
  }
  return {
    ok: true,
    built: {
      name,
      data: { columns: names, rows: dataRows },
      meta: { name, rows, columns: names, hiddenRowsSkipped, blankRowsSkipped, withheldCells },
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Normalize the supported script return shapes into a bounded result table. */
export function normalizeScriptResult(result: unknown, limit: number): NormalizedScriptResult {
  const maxRows = Math.min(Math.max(Math.floor(limit), 1), MAX_SCRIPT_ROWS)
  let columns: string[] = []
  let rows: unknown[][] = []
  if (isRecord(result) && Array.isArray(result.columns) && Array.isArray(result.rows)) {
    columns = result.columns.map((column) => String(column))
    rows = result.rows.map((row) => (Array.isArray(row) ? row : [row]))
  } else if (Array.isArray(result)) {
    if (result.length > 0 && result.every((row) => isRecord(row))) {
      const keySet = new Set<string>()
      for (const row of result) {
        if (isRecord(row)) for (const key of Object.keys(row)) keySet.add(key)
      }
      columns = [...keySet]
      rows = result.map((row) => columns.map((column) => (isRecord(row) ? row[column] ?? null : null)))
    } else if (result.some((row) => Array.isArray(row))) {
      const width = result.reduce<number>((max, row) => (Array.isArray(row) ? Math.max(max, row.length) : max), 0)
      columns = Array.from({ length: width }, (_, index) => 'col_' + (index + 1))
      rows = result.map((row) => (Array.isArray(row) ? row : [row]))
    } else {
      columns = ['value']
      rows = result.map((value) => [value])
    }
  } else {
    columns = ['value']
    rows = [[result]]
  }
  const truncated = rows.length > maxRows
  return { columns, rows: truncated ? rows.slice(0, maxRows) : rows, truncated }
}

function formatScriptNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  if (Number.isInteger(value)) return String(value)
  const abs = Math.abs(value)
  if (abs >= 1e15 || (abs > 0 && abs < 1e-4)) return value.toExponential(4)
  return String(Number(value.toFixed(4)))
}

export function formatScriptValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return formatScriptNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'bigint') return value.toString()
  let text: string
  if (typeof value === 'string') text = value
  else {
    try {
      text = JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item)) ?? String(value)
    } catch {
      text = String(value)
    }
  }
  const escaped = text.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n')
  return escaped.length > 200 ? escaped.slice(0, 200) + '…' : escaped
}

/** Validate and read the table inputs shared by the JavaScript and Python analysis tools. */
export async function prepareScriptTables(
  ctx: WorkbookReadContext,
  input: Pick<ScriptToolInput, 'range' | 'sheetId' | 'headerRow' | 'includeHiddenRows' | 'tables'>,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean } = {},
): Promise<{ ok: true; built: BuiltScriptTable[] } | { ok: false; error: string }> {
  const sources: ScriptTableSource[] = []
  if (input.range !== undefined) {
    if (typeof input.range !== 'string' || !input.range.trim()) {
      return { ok: false, error: 'range must be a non-empty string when provided.' }
    }
    sources.push({
      name: 'data',
      range: input.range,
      ...(input.sheetId !== undefined ? { sheetId: input.sheetId } : {}),
      ...(input.headerRow !== undefined ? { headerRow: input.headerRow } : {}),
      ...(input.includeHiddenRows !== undefined ? { includeHiddenRows: input.includeHiddenRows } : {}),
    })
  }
  if (input.tables !== undefined) {
    if (!Array.isArray(input.tables)) return { ok: false, error: 'tables must be an array.' }
    if (input.tables.length > MAX_SCRIPT_TABLES) return { ok: false, error: 'At most ' + MAX_SCRIPT_TABLES + ' tables are supported per script.' }
    for (const [index, table] of input.tables.entries()) {
      if (!table || typeof table !== 'object') return { ok: false, error: 'Each tables[] entry must be an object.' }
      sources.push({
        ...table,
        name: typeof table.name === 'string' && table.name.trim() ? table.name.trim() : 'table_' + (index + 1),
      })
    }
  }
  if (sources.length === 0) return { ok: false, error: 'Provide range for the primary table (registered as data) and/or tables[].' }
  const namesSeen = new Set<string>()
  let totalCells = 0
  for (const source of sources) {
    const name = source.name ?? 'data'
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return { ok: false, error: 'Table name "' + name + '" must start with a letter/underscore and contain only letters, digits and underscores.' }
    }
    if (namesSeen.has(name)) return { ok: false, error: 'Duplicate table name: ' + name }
    namesSeen.add(name)
    try {
      const bounds = parseRange(String(source.range ?? '').trim().toUpperCase())
      totalCells += rangeCellCount(bounds)
    } catch {
      return { ok: false, error: 'Cannot parse range for table ' + name + '.' }
    }
    if (totalCells > MAX_SCRIPT_CELLS) {
      return { ok: false, error: 'The combined source ranges exceed ' + MAX_SCRIPT_CELLS.toLocaleString('en-US') + ' cells.' }
    }
  }
  const built: BuiltScriptTable[] = []
  for (const source of sources) {
    const result = await readScriptTable(ctx, source, source.name ?? 'data', options)
    if (!result.ok) return result
    built.push(result.built)
  }
  return { ok: true, built }
}

export async function runWorkbookScript(
  ctx: WorkbookReadContext,
  input: ScriptToolInput,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean } = {},
): Promise<ScriptResult> {
  if (typeof input.script !== 'string' || !input.script.trim()) {
    return { ok: false, error: 'script must be a non-empty JavaScript function body.' }
  }
  if (input.script.length > MAX_SCRIPT_CHARS) {
    return { ok: false, error: 'script exceeds ' + MAX_SCRIPT_CHARS.toLocaleString('en-US') + ' characters.' }
  }
  const limitRaw = input.limit
  const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw)
    ? Math.min(Math.max(Math.floor(limitRaw), 1), MAX_SCRIPT_ROWS)
    : DEFAULT_SCRIPT_ROWS
  const prepared = await prepareScriptTables(ctx, input, options)
  if (!prepared.ok) return prepared
  const built = prepared.built
  const tableMap: Record<string, ScriptTableData> = {}
  for (const entry of built) tableMap[entry.name] = entry.data
  const outcome = await runScriptInWorker(tableMap, input.script, SCRIPT_TIMEOUT_MS)
  if (!outcome.ok) return { ok: false, error: 'Local script failed: ' + (outcome.error ?? 'unknown error') }
  if (outcome.result === undefined) {
    return { ok: false, error: 'Script returned no value. Return { columns, rows }, an array of objects/rows, or a scalar.' }
  }
  const normalized = normalizeScriptResult(outcome.result, limit)
  const headerLine = normalized.columns.map((column) => formatScriptValue(column)).join('\t')
  const tableLines = [headerLine]
  for (const row of normalized.rows) tableLines.push(row.map(formatScriptValue).join('\t'))
  if (normalized.rows.length === 0) tableLines.push('(no rows)')
  const metaLines = built.map((entry) => {
    const m = entry.meta
    return '  - ' + m.name + ': ' + m.rows + ' data rows; columns: ' + m.columns.join(', ') +
      '; hidden rows skipped: ' + m.hiddenRowsSkipped + '; blank rows skipped: ' + m.blankRowsSkipped +
      '; withheld cells excluded: ' + m.withheldCells
  })
  const scriptPreview = input.script.length > 2000 ? input.script.slice(0, 2000) + '…' : input.script
  const lines = [
    'Local JavaScript analysis (isolated Web Worker; no filesystem/network APIs; ' + SCRIPT_TIMEOUT_MS / 1000 + 's timeout).',
    'Input tables:',
    ...metaLines,
    'Script: ' + scriptPreview.replace(/\r?\n/g, '\n') ,
    'Rows returned: ' + normalized.rows.length + (normalized.truncated ? ' (limit ' + limit + '; more rows exist — aggregate/filter in the script or increase limit)' : '') + '.',
    ...tableLines,
  ]
  return {
    ok: true,
    output: lines.join('\n'),
    summary: '运行分析脚本',
    rowCount: normalized.rows.length,
    truncated: normalized.truncated,
    tables: built.map((entry) => entry.meta),
    table: { columns: normalized.columns, rows: normalized.rows },
  }
}
