import { columnLabel, parseRange, rangeCellCount } from '@easyoffice/xlsx-gateway/domain/cell-address'
import type { CellScalar } from '@easyoffice/xlsx-gateway/domain/workbook.types'
import { Bool, Float64, Table, Utf8, vectorFromArray, type Vector } from 'apache-arrow'
import { scanWorkbookRange } from './aggregate-range'
import { MAX_TABLE_QUERY_CELLS } from './table-query'
import type { WorkbookReadContext } from './workbook-readers'
import type { AnalysisOutput, AnalysisResultTable } from './analysis-output'

export const MAX_SQL_ROWS = 200
export const DEFAULT_SQL_ROWS = 50
export const MAX_SQL_TABLES = 6
export const MAX_SQL_CELLS = MAX_TABLE_QUERY_CELLS

export interface SqlTableSource {
  name?: string
  range: string
  sheetId?: string
  headerRow?: boolean
  includeHiddenRows?: boolean
}

export interface SqlQueryInput {
  sql: string
  range?: string
  sheetId?: string
  headerRow?: boolean
  includeHiddenRows?: boolean
  tables?: SqlTableSource[]
  limit?: number
  /** optional write-back target for the result table */
  output?: AnalysisOutput
}

export interface SqlQueryTableMeta {
  name: string
  rows: number
  columns: Array<{ name: string; type: string }>
  hiddenRowsSkipped: number
  blankRowsSkipped: number
  withheldCells: number
}

export interface SqlQuerySuccess {
  ok: true
  output: string
  summary: string
  rowCount: number
  truncated: boolean
  tables: SqlQueryTableMeta[]
  table?: AnalysisResultTable
  /** true when the optional output write-back applied to the workbook */
  written?: boolean
}

export interface SqlQueryFailure {
  ok: false
  error: string
}

export type SqlQueryResult = SqlQuerySuccess | SqlQueryFailure

export type SqlValidation = { ok: true; sql: string } | { ok: false; error: string }

function stripSqlNoise(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const ch = sql[i]!
    if (ch === "'") {
      i += 1
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { i += 2; continue }
          i += 1; break
        }
        i += 1
      }
      out += ' '
      continue
    }
    if (ch === '"') {
      i += 1
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') { i += 2; continue }
          i += 1; break
        }
        i += 1
      }
      out += ' '
      continue
    }
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2
      while (i < sql.length && sql[i] !== '\n') i += 1
      out += ' '
      continue
    }
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
      i += 2
      out += ' '
      continue
    }
    out += ch
    i += 1
  }
  return out
}

const WRITE_KEYWORDS = new Set([
  'ATTACH',
  'COPY',
  'INSTALL',
  'LOAD',
  'PRAGMA',
  'CALL',
  'CREATE',
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'EXPORT',
  'IMPORT',
  'VACUUM',
  'CHECKPOINT',
  'SET',
  'RESET',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'GRANT',
  'REVOKE',
  'MERGE',
])

/** Tokens after which a keyword-shaped word is a column/table name or alias. */
const IDENTIFIER_PREFIX = new Set([
  'AS',
  'SELECT',
  'DISTINCT',
  'ALL',
  'BY',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'ON',
  'HAVING',
  'WHEN',
  'THEN',
  'ELSE',
  'CASE',
  'FROM',
  'JOIN',
  'USING',
  'IN',
  'LIKE',
  'IS',
  'BETWEEN',
  'EXISTS',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'RETURNING',
  'WITH',
  'RECURSIVE',
  ',',
  '.',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '<=',
  '>=',
  '<>',
  '!=',
  '||',
  '::',
  '[',
  ']',
])

/** Contexts where a parenthesis starts a query/statement rather than an expression. */
const STATEMENT_PAREN_PREFIX = new Set([
  'AS',
  'MATERIALIZED',
  'FROM',
  'JOIN',
  'WITH',
  'EXPLAIN',
  'ANALYZE',
  'SELECT',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'THEN',
  'ELSE',
  'CASE',
  'USING',
  'ON',
  'IN',
  'RETURNING',
])

function sqlTokens(noise: string): string[] {
  return (
    noise.match(
      /[A-Za-z_][A-Za-z0-9_$]*|<>|!=|<=|>=|\|\||::|[(),.;=<>+\-*/%|!&^~\[\]]|[0-9]+(?:\.[0-9]+)?/g,
    ) ?? []
  )
}

/**
 * DuckDB allows WITH ... DELETE/INSERT/UPDATE and EXPLAIN ANALYZE INSERT, so
 * statement keywords must be rejected in statement positions. The same words
 * are legal column/table/alias names ("load", "set", "update", "call", ...),
 * so reject only when the preceding token is not an identifier context.
 */
function firstStatementKeyword(noise: string): string | null {
  const tokens = sqlTokens(noise).map((token) => token.toUpperCase())
  for (let index = 0; index < tokens.length; index += 1) {
    const upper = tokens[index]!
    if (!WRITE_KEYWORDS.has(upper)) continue
    const previous = tokens[index - 1]
    if (previous && IDENTIFIER_PREFIX.has(previous)) continue
    if (previous === '(') {
      const beforeParen = tokens[index - 2]
      if (beforeParen && !STATEMENT_PAREN_PREFIX.has(beforeParen)) continue
    }
    return upper
  }
  return null
}

export function validateReadOnlySql(rawSql: string): SqlValidation {
  if (typeof rawSql !== 'string') return { ok: false, error: 'sql must be a string.' }
  const sql = rawSql.trim().replace(/;\s*$/, '').trim()
  if (!sql) return { ok: false, error: 'sql must not be empty.' }
  const noise = stripSqlNoise(sql)
  if (noise.includes(';')) {
    return { ok: false, error: 'Only one read-only statement is allowed per query; remove extra semicolons/statements.' }
  }
  const upper = noise.toUpperCase().replace(/\s+/g, ' ').trim()
  if (!/^(SELECT|WITH|DESCRIBE|SUMMARIZE|EXPLAIN|SHOW)\b/.test(upper)) {
    return { ok: false, error: 'Only read-only SELECT / WITH / DESCRIBE / SUMMARIZE / EXPLAIN / SHOW queries are allowed.' }
  }
  const statementKeyword = firstStatementKeyword(noise)
  if (statementKeyword) {
    return {
      ok: false,
      error:
        'This SQL contains a write/admin statement or keyword (' +
        statementKeyword +
        '); only read-only analysis over the registered tables is allowed.',
    }
  }
  if (/\b(READ_[A-Z_]+|GLOB|SNIFF_CSV|PARQUET_SCAN|CSV_SCAN|JSON_SCAN|SQLITE_SCAN|POSTGRES_SCAN|MYSQL_SCAN|HTTPFS|PRAGMA_[A-Z_]+|WRITE_[A-Z_]+)\b/.test(upper)) {
    return { ok: false, error: 'File, network and extension table functions are not allowed in local analysis SQL; only the registered table(s) are available.' }
  }
  if (/\bQUERY\s*\(/.test(upper)) {
    return {
      ok: false,
      error:
        'Dynamic SQL through query(...) is not allowed in local analysis; write the SQL directly over the registered tables.',
    }
  }
  const withoutComments = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
  if (/\b(FROM|JOIN)\s+'/i.test(withoutComments)) {
    return { ok: false, error: 'File-backed FROM/JOIN targets are not allowed; reference registered tables by name.' }
  }
  return { ok: true, sql }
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

interface BuiltSqlTable {
  name: string
  table: Table
  meta: SqlQueryTableMeta
}

async function buildSqlTable(
  ctx: WorkbookReadContext,
  source: SqlTableSource,
  name: string,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean },
): Promise<{ ok: true; built: BuiltSqlTable } | { ok: false; error: string }> {
  const rangeLabel = String(source.range ?? '').trim().toUpperCase()
  if (!rangeLabel) return { ok: false, error: 'Every table needs a non-empty range.' }
  let bounds
  try {
    bounds = parseRange(rangeLabel)
  } catch {
    return { ok: false, error: 'Cannot parse range for table ' + name + ': ' + source.range }
  }
  if (rangeCellCount(bounds) > MAX_SQL_CELLS) {
    return { ok: false, error: 'Table ' + name + ' range exceeds ' + MAX_SQL_CELLS.toLocaleString('en-US') + ' cells; narrow the range.' }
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
    let scannedHeaders: string[] = []
    const headerScan = await scanWorkbookRange(
      ctx,
      targetSheetId,
      { ...bounds, endRow: bounds.startRow },
      scanOpts,
      (row) => {
        scannedHeaders = row.values.map((value) =>
          value === undefined || value === null ? '' : String(value).trim(),
        )
      },
    )
    if (!headerScan.ok) return { ok: false, error: headerScan.error }
    headers = scannedHeaders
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
  const columns: Record<string, Vector> = {}
  const columnMeta: Array<{ name: string; type: string }> = []
  names.forEach((columnName, index) => {
    const values = columnValues[index] ?? []
    const nonNull = values.filter((value) => value !== undefined && value !== null && value !== '')
    const isNumeric = nonNull.length > 0 && nonNull.every((value) => typeof value === 'number')
    const isBoolean = nonNull.length > 0 && nonNull.every((value) => typeof value === 'boolean')
    if (isNumeric) {
      columns[columnName] = vectorFromArray(
        values.map((value) => (value === undefined || value === null || value === '' ? null : (value as number))),
        new Float64(),
      )
      columnMeta.push({ name: columnName, type: 'DOUBLE' })
    } else if (isBoolean) {
      columns[columnName] = vectorFromArray(
        values.map((value) => (value === undefined || value === null || value === '' ? null : (value as boolean))),
        new Bool(),
      )
      columnMeta.push({ name: columnName, type: 'BOOLEAN' })
    } else {
      columns[columnName] = vectorFromArray(
        values.map((value) => (value === undefined || value === null || value === '' ? null : String(value))),
        new Utf8(),
      )
      columnMeta.push({ name: columnName, type: 'VARCHAR' })
    }
  })
  const table = new Table(columns)
  return {
    ok: true,
    built: {
      name,
      table,
      meta: { name, rows, columns: columnMeta, hiddenRowsSkipped, blankRowsSkipped, withheldCells },
    },
  }
}

function formatSqlNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  if (Number.isInteger(value)) return String(value)
  const abs = Math.abs(value)
  if (abs >= 1e15 || (abs > 0 && abs < 1e-4)) return value.toExponential(4)
  return String(Number(value.toFixed(4)))
}

function formatSqlValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return formatSqlNumber(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'bigint') return value.toString()
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
  const escaped = text.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n')
  return escaped.length > 200 ? escaped.slice(0, 200) + '…' : escaped
}

export async function queryWorkbookSql(
  ctx: WorkbookReadContext,
  input: SqlQueryInput,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean } = {},
): Promise<SqlQueryResult> {
  const checked = validateReadOnlySql(input.sql)
  if (!checked.ok) return checked
  const sources: SqlTableSource[] = []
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
    if (input.tables.length > MAX_SQL_TABLES) return { ok: false, error: 'At most ' + MAX_SQL_TABLES + ' tables are supported per SQL query.' }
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
    if (namesSeen.has(name.toLowerCase())) return { ok: false, error: 'Duplicate table name: ' + name }
    namesSeen.add(name.toLowerCase())
    try {
      const range = parseRange(String(source.range ?? '').trim().toUpperCase())
      totalCells += rangeCellCount(range)
    } catch {
      return { ok: false, error: 'Cannot parse range for table ' + name + '.' }
    }
    if (totalCells > MAX_SQL_CELLS) {
      return { ok: false, error: 'The combined source ranges exceed ' + MAX_SQL_CELLS.toLocaleString('en-US') + ' cells.' }
    }
  }
  const limitRaw = input.limit
  const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw)
    ? Math.min(Math.max(Math.floor(limitRaw), 1), MAX_SQL_ROWS)
    : DEFAULT_SQL_ROWS
  const built: BuiltSqlTable[] = []
  for (const source of sources) {
    const result = await buildSqlTable(ctx, source, source.name ?? 'data', options)
    if (!result.ok) return result
    built.push(result.built)
  }
  let engineResult
  try {
    const engine = await import('./sql-engine')
    engineResult = await engine.executeDuckDbSql({
      sql: checked.sql,
      tables: built.map((entry) => ({ name: entry.name, table: entry.table })),
      limit,
    })
  } catch (error) {
    return {
      ok: false,
      error: 'Local SQL engine failed: ' + (error instanceof Error ? error.message : String(error)),
    }
  }
  const shown = engineResult.rows.slice(0, limit)
  const truncated = engineResult.truncated || engineResult.rows.length > limit
  const headerLine = engineResult.columns.map((column) => formatSqlValue(column)).join('\t')
  const tableLines = [headerLine]
  for (const row of shown) tableLines.push(row.map(formatSqlValue).join('\t'))
  if (shown.length === 0) tableLines.push('(no rows)')
  const metaLines = built.map((entry) => {
    const m = entry.meta
    return '  - ' + m.name + ': ' + m.rows + ' data rows; columns: ' +
      m.columns.map((column) => column.name + ' (' + column.type + ')').join(', ') +
      '; hidden rows skipped: ' + m.hiddenRowsSkipped + '; blank rows skipped: ' + m.blankRowsSkipped +
      '; withheld cells excluded: ' + m.withheldCells
  })
  const sqlPreview = checked.sql.length > 4000 ? checked.sql.slice(0, 4000) + '…' : checked.sql
  const lines = [
    'Local DuckDB SQL analysis (read-only, in-memory; no external files or network).',
    'Registered tables:',
    ...metaLines,
    'SQL: ' + sqlPreview,
    'Rows returned: ' + shown.length + (truncated ? ' (limit ' + limit + '; more rows exist — add LIMIT/filter or aggregate in SQL)' : '') + '.',
    ...tableLines,
  ]
  return {
    ok: true,
    output: lines.join('\n'),
    summary: '查询表格 SQL',
    rowCount: shown.length,
    truncated,
    tables: built.map((entry) => entry.meta),
    table: { columns: engineResult.columns, rows: shown },
  }
}
