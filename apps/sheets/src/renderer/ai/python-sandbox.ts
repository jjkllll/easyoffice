import type { WorkbookReadContext } from './workbook-readers'
import {
  DEFAULT_SCRIPT_ROWS,
  MAX_SCRIPT_CHARS,
  MAX_SCRIPT_ROWS,
  formatScriptValue,
  normalizeScriptResult,
  prepareScriptTables,
  type ScriptResult,
  type ScriptTableMeta,
  type ScriptToolInput,
} from './script-sandbox'
import type { ScriptTableData } from './script-worker'
import { PYTHON_TIMEOUT_MS, runPythonInWorker } from './python-worker-client'

export type PythonToolInput = ScriptToolInput

export async function runWorkbookPython(
  ctx: WorkbookReadContext,
  input: PythonToolInput,
  options: { isRowVisible?: (sheetId: string, row: number) => boolean } = {},
): Promise<ScriptResult> {
  if (typeof input.script !== 'string' || !input.script.trim()) {
    return { ok: false, error: 'script must be a non-empty Python function body.' }
  }
  if (input.script.length > MAX_SCRIPT_CHARS) {
    return { ok: false, error: 'script exceeds ' + MAX_SCRIPT_CHARS.toLocaleString('en-US') + ' characters.' }
  }
  const prepared = await prepareScriptTables(ctx, input, options)
  if (!prepared.ok) return prepared
  const built = prepared.built
  const tableMap: Record<string, ScriptTableData> = {}
  for (const entry of built) tableMap[entry.name] = entry.data
  const outcome = await runPythonInWorker(tableMap, input.script, PYTHON_TIMEOUT_MS)
  if (!outcome.ok) return { ok: false, error: 'Local Python script failed: ' + (outcome.error ?? 'unknown error') }
  if (outcome.result === undefined) {
    return { ok: false, error: 'Python script returned no value. Return {columns, rows}, a pandas DataFrame, an array of rows/objects, or a scalar.' }
  }
  const limitRaw = input.limit
  const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw)
    ? Math.min(Math.max(Math.floor(limitRaw), 1), MAX_SCRIPT_ROWS)
    : DEFAULT_SCRIPT_ROWS
  const normalized = normalizeScriptResult(outcome.result, limit)
  const headerLine = normalized.columns.map((column) => formatScriptValue(column)).join('\t')
  const tableLines = [headerLine]
  for (const row of normalized.rows) tableLines.push(row.map(formatScriptValue).join('\t'))
  if (normalized.rows.length === 0) tableLines.push('(no rows)')
  const metaLines = built.map((entry) => {
    const m: ScriptTableMeta = entry.meta
    return '  - ' + m.name + ': ' + m.rows + ' data rows; columns: ' + m.columns.join(', ') +
      '; hidden rows skipped: ' + m.hiddenRowsSkipped + '; blank rows skipped: ' + m.blankRowsSkipped +
      '; withheld cells excluded: ' + m.withheldCells
  })
  const scriptPreview = input.script.length > 2000 ? input.script.slice(0, 2000) + '…' : input.script
  const lines = [
    'Local Python analysis (Pyodide + pandas in an isolated Web Worker; ' + PYTHON_TIMEOUT_MS / 1000 + 's timeout including interpreter/pandas startup).',
    'Input tables:',
    ...metaLines,
    'Script:',
    scriptPreview,
    'Rows returned: ' + normalized.rows.length + (normalized.truncated ? ' (limit ' + limit + '; more rows exist — aggregate/filter in the script or increase limit)' : '') + '.',
    ...tableLines,
  ]
  return {
    ok: true,
    output: lines.join('\n'),
    summary: '运行 Python 分析脚本',
    rowCount: normalized.rows.length,
    truncated: normalized.truncated,
    tables: built.map((entry) => entry.meta),
    table: { columns: normalized.columns, rows: normalized.rows },
  }
}
