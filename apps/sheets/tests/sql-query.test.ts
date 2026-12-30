import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as arrow from 'apache-arrow'
import type { WorkbookReadContext } from '../src/renderer/ai/workbook-readers'

const engine = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('../src/renderer/ai/sql-engine', () => ({ executeDuckDbSql: engine.execute }))

import { queryWorkbookSql, validateReadOnlySql } from '../src/renderer/ai/sql-query'

const TABLE = [
  ['Region', 'Product', 'Month', 'Sales', 'Units', 'Note'],
  ['East', 'Alpha', '2025-01', 100, 2, null],
  ['East', 'Beta', '2025-01', 250, 3, 'vip'],
  ['West', 'Alpha', '2025-01', 150, 1, 'new'],
  ['West', 'Beta', '2025-02', 300, 4, null],
  ['North', 'Alpha', '2025-02', 50, 1, 'hold'],
  ['North', 'Gamma', '2025-03', 400, 5, 'vip'],
  ['East', 'Alpha', '2025-02', 999, 9, 'hidden'],
] as const
const TARGETS = [
  ['Region', 'Target'],
  ['East', 1000],
  ['West', 1200],
  ['North', 900],
] as const

function cellsOf(table: readonly (readonly (string | number | null)[])[]) {
  const cells: Record<string, { value: string | number | boolean | null }> = {}
  table.forEach((row, r) =>
    row.forEach((value, c) => {
      cells[String.fromCharCode(65 + c) + String(r + 1)] = { value }
    }),
  )
  return cells
}

function demoCtx(tables: Array<{ id: string; rows: readonly (readonly (string | number | null)[])[] }> = [
  { id: 'sheet-1', rows: TABLE },
  { id: 'sheet-2', rows: TARGETS },
]): WorkbookReadContext {
  return {
    univerRef: {
      current: {
        univerAPI: {
          getActiveWorkbook: () => ({
            getActiveSheet: () => ({ getSheetId: () => 'sheet-1' }),
            getSheetBySheetId: () => null,
          }),
        },
      },
    },
    lazyWorkbookRef: { current: null },
    adapterRef: {
      current: {
        getSnapshot: () => ({
          revision: 0,
          sheets: tables.map((t) => ({ id: t.id, name: t.id, cells: cellsOf(t.rows) })),
        }),
      },
    },
  } as unknown as WorkbookReadContext
}

beforeEach(() => {
  engine.execute.mockReset()
})

describe('validateReadOnlySql', () => {
  it('accepts read-only SELECT/WITH/DESCRIBE/SUMMARIZE/EXPLAIN/SHOW statements', () => {
    for (const sql of [
      'SELECT * FROM data',
      'WITH x AS (SELECT 1 AS n) SELECT n FROM x',
      '  -- comment\n SELECT Region, sum(Sales) FROM data GROUP BY Region;  ',
      'DESCRIBE data',
      'SUMMARIZE data',
      'EXPLAIN SELECT * FROM data',
      'EXPLAIN ANALYZE SELECT * FROM data',
      'SELECT Region, SUM(Sales) AS load FROM data GROUP BY Region ORDER BY load',
      'select Region as update, Sales as load from data order by load',
      'WITH load AS (SELECT 1 AS n) SELECT n FROM load',
    ]) {
      expect(validateReadOnlySql(sql).ok, sql).toBe(true)
    }
  })

  it('rejects writes, admin statements, multiple statements and file/network table functions', () => {
    for (const sql of [
      '',
      'DELETE FROM data',
      'INSERT INTO data VALUES (1)',
      'CREATE TABLE x AS SELECT * FROM data',
      'DROP TABLE data',
      'SET threads = 8',
      'ATTACH ? AS x',
      'SELECT 1; DROP TABLE data',
      'SELECT * FROM read_csv_auto(\'file.csv\')',
      "SELECT * FROM 'file.csv'",
      'PRAGMA table_info(\'data\')',
      'CALL pragma_version()',
      'SELECT * FROM pragma_version()',
      'INSTALL httpfs',
      'LOAD httpfs',
      'EXPLAIN DELETE FROM data',
      'EXPLAIN ANALYZE DELETE FROM data',
      "EXPLAIN ANALYZE INSERT INTO data VALUES ('X', 1)",
      'WITH x AS (SELECT 1) DELETE FROM data',
      'WITH x AS (SELECT 1) UPDATE data SET Sales = 0',
      'WITH x AS (SELECT 1) INSERT INTO data VALUES (1)',
      'WITH x AS (DELETE FROM data) SELECT * FROM x',
      'SELECT (DELETE FROM data)',
      "SELECT * FROM query('SELECT * FROM data')",
    ]) {
      expect(validateReadOnlySql(sql).ok, sql).toBe(false)
    }
  })
})

describe('queryWorkbookSql', () => {
  it('registers the primary table as data with typed Arrow columns and skips hidden rows', async () => {
    engine.execute.mockResolvedValue({
      columns: ['Region', 'total'],
      rows: [['West', 450], ['East', 350], ['North', 400]],
      truncated: false,
    })
    const outcome = await queryWorkbookSql(
      demoCtx(),
      { sql: 'SELECT Region, sum(Sales) AS total FROM data GROUP BY Region', range: 'A1:F8', limit: 10 },
      { isRowVisible: (_sheetId, row) => row !== 7 },
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const call = engine.execute.mock.calls[0]![0] as {
      sql: string
      limit: number
      tables: Array<{ name: string; table: arrow.Table }>
    }
    expect(call.limit).toBe(10)
    expect(call.tables.map((t) => t.name)).toEqual(['data'])
    const table = call.tables[0]!.table
    expect(table.numRows).toBe(6)
    expect(table.schema.fields.map((f) => f.name)).toEqual([
      'Region', 'Product', 'Month', 'Sales', 'Units', 'Note',
    ])
    expect(table.schema.fields.map((f) => String(f.type))).toEqual([
      'Utf8', 'Utf8', 'Utf8', 'Float64', 'Float64', 'Utf8',
    ])
    expect(outcome.tables[0]).toMatchObject({
      name: 'data',
      rows: 6,
      hiddenRowsSkipped: 1,
      blankRowsSkipped: 0,
      withheldCells: 0,
    })
    expect(outcome.output).toContain('Local DuckDB SQL analysis')
    expect(outcome.output).toContain('Region (VARCHAR)')
    expect(outcome.output).toContain('Sales (DOUBLE)')
    expect(outcome.output).toContain('Region\ttotal\nWest\t450')
  })

  it('supports additional named tables for joins and reports truncation', async () => {
    engine.execute.mockResolvedValue({
      columns: ['Region', 'Sales', 'Target'],
      rows: [['East', 350, 1000], ['West', 450, 1200]],
      truncated: false,
    })
    const outcome = await queryWorkbookSql(demoCtx(), {
      sql: 'SELECT d.Region, sum(d.Sales) AS Sales, t.Target FROM data d JOIN targets t ON d.Region = t.Region GROUP BY d.Region, t.Target',
      range: 'A1:F8',
      tables: [{ name: 'targets', range: 'A1:B4', sheetId: 'sheet-2' }],
      limit: 2,
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const call = engine.execute.mock.calls[0]![0] as { tables: Array<{ name: string; table: arrow.Table }> }
    expect(call.tables.map((t) => t.name)).toEqual(['data', 'targets'])
    expect(call.tables[1]!.table.numRows).toBe(3)
    expect(call.tables[1]!.table.schema.fields.map((f) => f.name)).toEqual(['Region', 'Target'])
    expect(outcome.output).toContain('targets: 3 data rows')
    expect(outcome.output).toContain('Rows returned: 2')
  })

  it('renames blank and duplicate headers before registering the SQL table', async () => {
    engine.execute.mockResolvedValue({ columns: ['ok'], rows: [[1]], truncated: false })
    const ctx = demoCtx([
      { id: 'sheet-1', rows: [['Region', 'Total Sales', 'Total Sales', ''], ['East', 10, 20, 30]] },
    ])
    const outcome = await queryWorkbookSql(ctx, { sql: 'SELECT * FROM data', range: 'A1:D2' })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const call = engine.execute.mock.calls[0]![0] as { tables: Array<{ table: arrow.Table }> }
    expect(call.tables[0]!.table.schema.fields.map((f) => f.name)).toEqual([
      'Region', 'Total Sales', 'Total Sales_2', 'col_4',
    ])
    expect(outcome.tables[0]!.columns.map((c) => c.name)).toEqual([
      'Region', 'Total Sales', 'Total Sales_2', 'col_4',
    ])
  })

  it('validates SQL/specs before touching the engine and surfaces engine failures', async () => {
    const write = await queryWorkbookSql(demoCtx(), { sql: 'DROP TABLE data', range: 'A1:F8' })
    expect(write.ok).toBe(false)
    if (!write.ok) expect(write.error).toContain('read-only')
    expect(engine.execute).not.toHaveBeenCalled()
    const badName = await queryWorkbookSql(demoCtx(), {
      sql: 'SELECT 1',
      range: 'A1:F8',
      tables: [{ name: 'bad name; DROP', range: 'A1:B4', sheetId: 'sheet-2' }],
    })
    expect(badName.ok).toBe(false)
    const missing = await queryWorkbookSql(demoCtx(), { sql: 'SELECT 1' })
    expect(missing.ok).toBe(false)
    engine.execute.mockRejectedValue(new Error('boom'))
    const failed = await queryWorkbookSql(demoCtx(), { sql: 'SELECT 1', range: 'A1:F8' })
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toContain('boom')
  })
})
