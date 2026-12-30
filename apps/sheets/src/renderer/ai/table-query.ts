import { columnLabel, parseRange, rangeCellCount, type RangeBounds } from '@easyoffice/xlsx-gateway/domain/cell-address'
import type { CellScalar } from '@easyoffice/xlsx-gateway/domain/workbook.types'
import { scanWorkbookRange } from './aggregate-range'
import type { WorkbookReadContext } from './workbook-readers'
import type { AnalysisOutput, AnalysisResultTable } from './analysis-output'

/** Deterministic table analysis: filters -> group-by -> metrics -> sort/limit. */

export const MAX_TABLE_QUERY_CELLS = 300_000
export const MAX_TABLE_QUERY_ROWS = 200
export const DEFAULT_TABLE_QUERY_ROWS = 50

export type TableQueryFilterOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'in'
  | 'between'
  | 'empty'
  | 'notEmpty'
  | 'regex'

export type TableQueryMetricOp =
  | 'count'
  | 'countNonEmpty'
  | 'countDistinct'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max'
  | 'median'
  | 'p50'
  | 'p90'
  | 'p95'
  | 'stddev'

export interface TableQueryFilter {
  column: string
  op: TableQueryFilterOp
  value?: CellScalar
  values?: CellScalar[]
  value2?: CellScalar
  caseSensitive?: boolean
}

export interface TableQueryMetric {
  op: TableQueryMetricOp
  column?: string
  as?: string
}

export interface TableQuerySort {
  key: string
  dir?: 'asc' | 'desc'
}

export interface TableQueryInput {
  range: string
  headerRow?: boolean
  includeHiddenRows?: boolean
  filters?: TableQueryFilter[]
  groupBy?: string[]
  metrics?: TableQueryMetric[]
  sort?: TableQuerySort[]
  limit?: number
  /** optional write-back target for the result table */
  output?: AnalysisOutput
}

export interface TableQuerySuccess {
  ok: true
  output: string
  summary: string
  truncated: boolean
  rowCount: number
  matchedRows: number
  groupedRows: number
  hiddenRowsSkipped: number
  withheldCells: number
  /** raw result table (useful for optional workbook write-back) */
  table?: AnalysisResultTable
  /** true when the optional output write-back applied to the workbook */
  written?: boolean
}

export interface TableQueryFailure {
  ok: false
  error: string
}

export type TableQueryResult = TableQuerySuccess | TableQueryFailure

const FILTER_OPS: ReadonlySet<string> = new Set([
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'in',
  'between',
  'empty',
  'notEmpty',
  'regex',
])

const METRIC_OPS: ReadonlySet<string> = new Set([
  'count',
  'countNonEmpty',
  'countDistinct',
  'sum',
  'avg',
  'min',
  'max',
  'median',
  'p50',
  'p90',
  'p95',
  'stddev',
])

const NUMERIC_METRICS: ReadonlySet<string> = new Set([
  'sum',
  'avg',
  'min',
  'max',
  'median',
  'p50',
  'p90',
  'p95',
  'stddev',
])

function isEmpty(value: CellScalar | undefined): boolean {
  return value === undefined || value === null || value === ''
}

function numericValue(value: CellScalar | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

function displayText(value: CellScalar | undefined, limit = 80): string {
  if (value === undefined) return '(withheld)'
  if (value === null || value === '') return '(empty)'
  const text =
    typeof value === 'string'
      ? value.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n')
      : String(value)
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

function formatMetric(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  if (Number.isInteger(value)) return String(value)
  const abs = Math.abs(value)
  if (abs >= 1e15 || (abs > 0 && abs < 1e-4)) return value.toExponential(4)
  return String(Number(value.toFixed(4)))
}

function keyOf(value: CellScalar | undefined): string {
  if (value === undefined) return 'u:'
  if (value === null) return 'n:'
  if (typeof value === 'number') return 'n:' + String(value)
  if (typeof value === 'boolean') return 'b:' + String(value)
  return 's:' + String(value)
}

function comparable(value: CellScalar | undefined, caseSensitive: boolean): string | number | null {
  if (isEmpty(value)) return null
  const n = numericValue(value)
  if (n !== null) return n
  const text = String(value)
  return caseSensitive ? text : text.toLowerCase()
}

function equalsValue(a: CellScalar | undefined, b: CellScalar | undefined, caseSensitive: boolean): boolean {
  if (a === undefined || b === undefined) return false
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b)
  const na = numericValue(a)
  const nb = numericValue(b)
  if (na !== null && nb !== null) return na === nb
  const sa = String(a)
  const sb = String(b)
  return caseSensitive ? sa === sb : sa.toLowerCase() === sb.toLowerCase()
}

function orderValues(a: CellScalar | undefined, b: CellScalar | undefined): number {
  if (a === undefined || b === undefined) return 0
  const na = numericValue(a)
  const nb = numericValue(b)
  if (na !== null && nb !== null) return na - nb
  return String(a).localeCompare(String(b))
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null
  if (sorted.length === 1) return sorted[0]!
  const rank = (p / 100) * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const low = sorted[lower]!
  const high = sorted[upper]!
  return low + (high - low) * (rank - lower)
}

interface ResolvedFilter {
  index: number
  filter: TableQueryFilter
}

interface ResolvedMetric {
  index: number | null
  metric: TableQueryMetric
  alias: string
}

interface MetricState {
  count: number
  nonEmpty: number
  distinct: Set<string>
  numericCount: number
  sum: number
  min: number | null
  max: number | null
  values: number[] | null
}

interface GroupState {
  keys: Array<CellScalar | undefined>
  metrics: MetricState[]
}

function emptyMetricState(op: TableQueryMetricOp): MetricState {
  return {
    count: 0,
    nonEmpty: 0,
    distinct: new Set(),
    numericCount: 0,
    sum: 0,
    min: null,
    max: null,
    values:
      op === 'median' || op === 'p50' || op === 'p90' || op === 'p95' || op === 'stddev'
        ? []
        : null,
  }
}

function filterMatches(values: readonly (CellScalar | undefined)[], filter: ResolvedFilter): boolean {
  const raw = values[filter.index]
  if (raw === undefined) return false // withheld cell: never use as filter evidence
  const { op, value, values: list, value2, caseSensitive } = filter.filter
  const cs = caseSensitive === true
  if (op === 'empty') return isEmpty(raw)
  if (op === 'notEmpty') return !isEmpty(raw)
  if (op === 'in') return (list ?? []).some((candidate) => equalsValue(raw, candidate, cs))
  if (op === 'between') {
    if (isEmpty(raw) || isEmpty(value) || isEmpty(value2)) return false
    const lo = comparable(value, cs)
    const hi = comparable(value2, cs)
    const current = comparable(raw, cs)
    if (lo === null || hi === null || current === null) return false
    if (typeof current === 'number' && typeof lo === 'number' && typeof hi === 'number') {
      return current >= lo && current <= hi
    }
    if (typeof current === 'string' && typeof lo === 'string' && typeof hi === 'string') {
      return current >= lo && current <= hi
    }
    return false
  }
  if (op === 'contains' || op === 'notContains' || op === 'startsWith' || op === 'endsWith' || op === 'regex') {
    if (isEmpty(raw) || isEmpty(value)) return op === 'notContains'
    const hay = cs ? String(raw) : String(raw).toLowerCase()
    const needle = cs ? String(value) : String(value).toLowerCase()
    if (op === 'regex') {
      try {
        const re = new RegExp(String(value), cs ? '' : 'i')
        return re.test(String(raw))
      } catch {
        return false
      }
    }
    const hit =
      op === 'contains' || op === 'notContains'
        ? hay.includes(needle)
        : op === 'startsWith'
          ? hay.startsWith(needle)
          : hay.endsWith(needle)
    return op === 'notContains' ? !hit : hit
  }
  if (op === 'eq') return equalsValue(raw, value, cs)
  if (op === 'ne') return !equalsValue(raw, value, cs)
  if (isEmpty(raw) || isEmpty(value)) return false
  const a = comparable(raw, cs)
  const b = comparable(value, cs)
  if (a === null || b === null || typeof a !== typeof b) return false
  const comparison = typeof a === 'number' ? a - (b as number) : String(a).localeCompare(String(b))
  return op === 'gt' ? comparison > 0 : op === 'gte' ? comparison >= 0 : op === 'lt' ? comparison < 0 : comparison <= 0
}

function resultValue(state: MetricState, op: TableQueryMetricOp): number | null {
  if (op === 'count') return state.count
  if (op === 'countNonEmpty') return state.nonEmpty
  if (op === 'countDistinct') return state.distinct.size
  if (op === 'sum') return state.numericCount > 0 ? state.sum : null
  if (op === 'avg') return state.numericCount > 0 ? state.sum / state.numericCount : null
  if (op === 'min') return state.min
  if (op === 'max') return state.max
  if (!state.values || state.values.length === 0) return null
  if (op === 'median' || op === 'p50') {
    const sorted = [...state.values].sort((a, b) => a - b)
    return percentile(sorted, 50)
  }
  if (op === 'p90' || op === 'p95') {
    const sorted = [...state.values].sort((a, b) => a - b)
    return percentile(sorted, op === 'p90' ? 90 : 95)
  }
  if (op === 'stddev') {
    if (state.values.length < 2) return null
    const mean = state.sum / state.values.length
    let squares = 0
    for (const value of state.values) squares += (value - mean) ** 2
    return Math.sqrt(squares / (state.values.length - 1))
  }
  return null
}

interface ColumnRef {
  index: number
  label: string
}

function resolveColumn(
  ref: string | undefined,
  headers: readonly string[],
  bounds: RangeBounds,
): ColumnRef | string {
  if (ref === undefined || !ref.trim()) return 'column is required'
  const wanted = ref.trim()
  const width = bounds.endColumn - bounds.startColumn + 1
  const labels = Array.from({ length: width }, (_, offset) => columnLabel(bounds.startColumn + offset))
  const exact: number[] = []
  const insensitive: number[] = []
  headers.forEach((header, index) => {
    if (!header) return
    if (header === wanted) exact.push(index)
    if (header.toLowerCase() === wanted.toLowerCase()) insensitive.push(index)
  })
  if (exact.length > 1) return `Ambiguous header "${wanted}" (duplicate headers); use the column letter instead.`
  if (exact.length === 1) return { index: exact[0]!, label: headers[exact[0]!]! }
  const letter = labels.findIndex((label) => label.toLowerCase() === wanted.toLowerCase())
  if (letter >= 0) return { index: letter, label: headers[letter] || labels[letter]! }
  if (insensitive.length > 1) return `Ambiguous header "${wanted}" (case-insensitive duplicates); use the column letter instead.`
  if (insensitive.length === 1) return { index: insensitive[0]!, label: headers[insensitive[0]!]! }
  const available = headers.map((header, index) => header || labels[index]).join(', ')
  return `Unknown column "${wanted}". Available columns in the range: ${available}`
}

function parseLimit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_TABLE_QUERY_ROWS
  return Math.min(Math.max(Math.floor(raw), 1), MAX_TABLE_QUERY_ROWS)
}

function sortRows(rows: Array<{ keys: Array<CellScalar | undefined>; values: Array<number | null> }>, sort: readonly TableQuerySort[], groupCount: number, aliases: readonly string[], defaultFirstMetric: boolean): void {
  const resolveSort = (key: string): { group: number } | { metric: number } | null => {
    const trimmed = key.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('group:')) {
      const n = Number(trimmed.slice(6))
      return n >= 0 && n < groupCount ? { group: n } : null
    }
    if (trimmed.startsWith('metric:')) {
      const n = Number(trimmed.slice(7))
      return n >= 0 && n < aliases.length ? { metric: n } : null
    }
    return null
  }
  const specs = sort.length > 0
    ? sort.map((entry) => ({ target: resolveSort(entry.key), dir: entry.dir === 'desc' ? -1 : 1 }))
    : defaultFirstMetric && aliases.length > 0
      ? [{ target: { metric: 0 }, dir: -1 }]
      : Array.from({ length: groupCount }, (_, index) => ({ target: { group: index }, dir: 1 }))
  rows.sort((left, right) => {
    for (const spec of specs) {
      if (!spec.target) continue
      let a: CellScalar | undefined
      let b: CellScalar | undefined
      if ('group' in spec.target) {
        a = left.keys[spec.target.group]
        b = right.keys[spec.target.group]
        const aEmpty = a === undefined || a === null
        const bEmpty = b === undefined || b === null
        if (aEmpty && bEmpty) continue
        if (aEmpty) return 1
        if (bEmpty) return -1
        const order = orderValues(a, b)
        if (order !== 0) return order * spec.dir
      } else {
        a = left.values[spec.target.metric] ?? undefined
        b = right.values[spec.target.metric] ?? undefined
        const aEmpty = a === undefined || a === null
        const bEmpty = b === undefined || b === null
        if (aEmpty && bEmpty) continue
        if (aEmpty) return 1
        if (bEmpty) return -1
        const order = orderValues(a, b)
        if (order !== 0) return order * spec.dir
      }
    }
    return 0
  })
}

export async function queryWorkbookTable(
  ctx: WorkbookReadContext,
  sheetIdArg: string | undefined,
  input: TableQueryInput,
  options: { isRowVisible?: (row: number) => boolean } = {},
): Promise<TableQueryResult> {
  const rangeLabel = String(input.range ?? '').trim().toUpperCase()
  if (!rangeLabel) return { ok: false, error: 'range must be a non-empty string' }
  let bounds: RangeBounds
  try {
    bounds = parseRange(rangeLabel)
  } catch {
    return { ok: false, error: `Cannot parse range: ${input.range}` }
  }
  if (rangeCellCount(bounds) > MAX_TABLE_QUERY_CELLS) {
    return {
      ok: false,
      error: `The range contains more than ${MAX_TABLE_QUERY_CELLS.toLocaleString('en-US')} cells; narrow the range or use aggregate_range for simple statistics.`,
    }
  }
  const headerEnabled = input.headerRow !== false
  if (headerEnabled && bounds.endRow <= bounds.startRow) {
    return { ok: false, error: 'The range must include a header row and at least one data row, or set headerRow=false.' }
  }
  const width = bounds.endColumn - bounds.startColumn + 1
  const letters = Array.from({ length: width }, (_, offset) => columnLabel(bounds.startColumn + offset))
  let headers: string[] = []
  if (headerEnabled) {
    const headerBounds = { ...bounds, endRow: bounds.startRow }
    const headerScan = await scanWorkbookRange(ctx, sheetIdArg, headerBounds, options, (row) => {
      headers = row.values.map((value) => (isEmpty(value) ? '' : String(value).trim()))
    })
    if (!headerScan.ok) return { ok: false, error: headerScan.error }
  } else {
    headers = letters.map(() => '')
  }
  if (input.filters !== undefined && !Array.isArray(input.filters)) return { ok: false, error: 'filters must be an array.' }
  if (input.groupBy !== undefined && !Array.isArray(input.groupBy)) return { ok: false, error: 'groupBy must be an array.' }
  if (input.metrics !== undefined && !Array.isArray(input.metrics)) return { ok: false, error: 'metrics must be an array.' }
  if (input.sort !== undefined && !Array.isArray(input.sort)) return { ok: false, error: 'sort must be an array.' }

  const filters: ResolvedFilter[] = []
  for (const rawFilter of input.filters ?? []) {
    if (!rawFilter || typeof rawFilter !== 'object') return { ok: false, error: 'Each filter must be an object.' }
    if (typeof rawFilter.op !== 'string' || !FILTER_OPS.has(rawFilter.op)) {
      return { ok: false, error: `Unknown filter op "${String(rawFilter.op)}" on column "${String(rawFilter.column)}".` }
    }
    const column = resolveColumn(rawFilter.column, headers, bounds)
    if (typeof column === 'string') return { ok: false, error: column }
    const op = rawFilter.op as TableQueryFilterOp
    if (op === 'in' && (!Array.isArray(rawFilter.values) || rawFilter.values.length === 0)) {
      return { ok: false, error: `Filter on "${column.label}" with op in needs a non-empty values array.` }
    }
    if (op === 'between' && (rawFilter.value === undefined || rawFilter.value2 === undefined)) {
      return { ok: false, error: `Filter on "${column.label}" with op between needs value and value2.` }
    }
    if (op === 'regex') {
      try {
        new RegExp(String(rawFilter.value), rawFilter.caseSensitive === true ? '' : 'i')
      } catch (error) {
        return {
          ok: false,
          error: `Invalid regex on "${column.label}": ${error instanceof Error ? error.message : String(error)}`,
        }
      }
    }
    if (
      op !== 'in' &&
      op !== 'between' &&
      op !== 'empty' &&
      op !== 'notEmpty' &&
      (rawFilter.value === undefined || rawFilter.value === null)
    ) {
      return { ok: false, error: `Filter on "${column.label}" with op ${op} needs value.` }
    }
    filters.push({ index: column.index, filter: { ...rawFilter, op, column: column.label } })
  }
  if ((input.filters?.length ?? 0) > 20) return { ok: false, error: 'At most 20 filters are supported.' }
  if ((input.groupBy?.length ?? 0) > 6) return { ok: false, error: 'At most 6 groupBy columns are supported.' }

  const groupRefs: ColumnRef[] = []
  for (const ref of input.groupBy ?? []) {
    const column = resolveColumn(ref, headers, bounds)
    if (typeof column === 'string') return { ok: false, error: column }
    groupRefs.push(column)
  }
  const rawMetrics = input.metrics && input.metrics.length > 0 ? input.metrics : [{ op: 'count' as const, as: 'count' }]
  if (rawMetrics.length > 10) return { ok: false, error: 'At most 10 metrics are supported.' }
  const metrics: ResolvedMetric[] = []
  const usedAliases = new Set<string>()
  for (const rawMetric of rawMetrics) {
    if (!rawMetric || typeof rawMetric !== 'object' || typeof rawMetric.op !== 'string' || !METRIC_OPS.has(rawMetric.op)) {
      return { ok: false, error: `Unknown metric op "${String(rawMetric?.op)}".` }
    }
    const op = rawMetric.op as TableQueryMetricOp
    let column: ColumnRef | null = null
    if (op !== 'count') {
      const resolved = resolveColumn(rawMetric.column, headers, bounds)
      if (typeof resolved === 'string') return { ok: false, error: resolved }
      column = resolved
    }
    const baseAlias = (typeof rawMetric.as === 'string' && rawMetric.as.trim()) || `${op}(${column ? column.label : '*'})`
    let alias = baseAlias
    let suffix = 2
    while (usedAliases.has(alias)) alias = `${baseAlias}_${suffix++}`
    usedAliases.add(alias)
    metrics.push({ index: column?.index ?? null, metric: { ...rawMetric, op, ...(column ? { column: column.label } : {}) }, alias })
  }
  const columnNames = [...groupRefs.map((ref) => ref.label), ...metrics.map((metric) => metric.alias)]
  const sort = Array.isArray(input.sort) ? input.sort : []
  for (const entry of sort) {
    if (!entry || typeof entry.key !== 'string') return { ok: false, error: 'Each sort entry needs a key.' }
  }
  const resolveSortTarget = (key: string): { group: number } | { metric: number } | string => {
    const trimmed = key.trim()
    if (trimmed.startsWith('group:')) {
      const n = Number(trimmed.slice(6))
      return Number.isInteger(n) && n >= 0 && n < groupRefs.length ? { group: n } : `Unknown sort target "${key}".`
    }
    if (trimmed.startsWith('metric:')) {
      const n = Number(trimmed.slice(7))
      return Number.isInteger(n) && n >= 0 && n < metrics.length ? { metric: n } : `Unknown sort target "${key}".`
    }
    const groupIndex = groupRefs.findIndex((ref) => ref.label.toLowerCase() === trimmed.toLowerCase())
    if (groupIndex >= 0) return { group: groupIndex }
    const metricIndex = metrics.findIndex((metric) => metric.alias.toLowerCase() === trimmed.toLowerCase())
    if (metricIndex >= 0) return { metric: metricIndex }
    return `Unknown sort key "${key}". Available keys: ${columnNames.join(', ')}`
  }
  const normalizedSort: TableQuerySort[] = []
  for (const entry of sort) {
    const target = resolveSortTarget(entry.key)
    if (typeof target === 'string') return { ok: false, error: target }
    normalizedSort.push({ key: 'group' in target ? `group:${target.group}` : `metric:${target.metric}`, dir: entry.dir === 'desc' ? 'desc' : 'asc' })
  }
  const limit = parseLimit(input.limit)
  const includeHiddenRows = input.includeHiddenRows === true
  const dataBounds = headerEnabled ? { ...bounds, startRow: bounds.startRow + 1 } : bounds
  const groups = new Map<string, GroupState>()
  let sourceRows = 0
  let matchedRows = 0
  let blankRows = 0
  let hiddenRowsSkipped = 0
  let ungroupableRows = 0
  let withheldCells = 0
  const scan = await scanWorkbookRange(ctx, sheetIdArg, dataBounds, options, (row) => {
    sourceRows += 1
    if (row.hidden && !includeHiddenRows) {
      hiddenRowsSkipped += 1
      return
    }
    for (const value of row.values) if (value === undefined) withheldCells += 1
    if (!row.values.some((value) => !isEmpty(value))) {
      blankRows += 1
      return
    }
    for (const filter of filters) {
      if (!filterMatches(row.values, filter)) return
    }
    matchedRows += 1
    const keys = groupRefs.map((ref) => row.values[ref.index])
    if (groupRefs.length > 0 && keys.some((value) => value === undefined)) {
      ungroupableRows += 1
      return
    }
    const key = keys.map(keyOf).join('\u0001')
    let group = groups.get(key)
    if (!group) {
      group = { keys, metrics: metrics.map((metric) => emptyMetricState(metric.metric.op)) }
      groups.set(key, group)
    }
    metrics.forEach((metric, index) => {
      const state = group!.metrics[index]!
      state.count += 1
      const raw = metric.index === null ? null : row.values[metric.index]
      if (metric.metric.op === 'count') return
      if (raw === undefined) return
      if (!isEmpty(raw)) state.nonEmpty += 1
      if (metric.metric.op === 'countNonEmpty') return
      if (raw === null || raw === '') return
      if (metric.metric.op === 'countDistinct') {
        state.distinct.add(keyOf(raw))
        return
      }
      if (!NUMERIC_METRICS.has(metric.metric.op)) return
      const n = numericValue(raw)
      if (n === null) return
      state.numericCount += 1
      state.sum += n
      if (state.min === null || n < state.min) state.min = n
      if (state.max === null || n > state.max) state.max = n
      state.values?.push(n)
    })
  })
  if (!scan.ok) return { ok: false, error: scan.error }
  const rows = [...groups.values()].map((group) => ({
    keys: group.keys,
    values: metrics.map((metric, index) => resultValue(group.metrics[index]!, metric.metric.op)),
  }))
  const defaultFirstMetric = input.sort === undefined || input.sort.length === 0
  sortRows(rows, normalizedSort, groupRefs.length, metrics.map((metric) => metric.alias), defaultFirstMetric)
  const truncated = rows.length > limit
  const shown = rows.slice(0, limit)
  const headerLine = columnNames.map((name) => displayText(name)).join('\t')
  const table = [headerLine] 
  for (const row of shown) {
    const cells = [
      ...row.keys.map((value) => displayText(value)),
      ...row.values.map(formatMetric),
    ]
    table.push(cells.join('\t'))
  }
  const lines = [
    `Table query: range ${rangeLabel}${sheetIdArg ? ` on sheet ${sheetIdArg}` : ''}; header row: ${headerEnabled ? 'yes' : 'no'}; hidden rows: ${includeHiddenRows ? 'included' : 'skipped'}.`,
    `Rows: source data rows ${sourceRows}; after filters ${matchedRows}; groups ${rows.length}; returned ${shown.length}${truncated ? ` (limit ${limit}; more groups exist — increase limit or add a filter/groupBy)` : ''}.`,
    `Hidden rows skipped: ${hiddenRowsSkipped}; blank rows skipped: ${blankRows}; withheld cells excluded: ${withheldCells}${ungroupableRows > 0 ? `; rows skipped because a groupBy cell is withheld: ${ungroupableRows}` : ''}.`,
    ...(filters.length > 0 ? [`Filters: ${filters.map((entry) => { const f = entry.filter; const col = entry.filter.column; return f.op === 'in' ? `${col} in [${(f.values ?? []).map((v) => displayText(v)).join(', ')}]` : (f.op === 'between' ? `${col} between ${displayText(f.value)} and ${displayText(f.value2)}` : `${col} ${f.op}${f.value !== undefined ? ` ${displayText(f.value)}` : ''}`); }).join('; ')}`] : []),
    `Columns: ${columnNames.join(', ')}`,
    ...(shown.length === 0 ? ['(no matching rows)'] : table),
  ]
  return {
    ok: true,
    output: lines.join('\n'),
    summary: `查询表格 ${rangeLabel}`,
    truncated,
    rowCount: shown.length,
    matchedRows,
    groupedRows: rows.length,
    hiddenRowsSkipped,
    withheldCells,
    table: {
      columns: columnNames,
      rows: shown.map((row) => [...row.keys, ...row.values]),
    },
  }
}
