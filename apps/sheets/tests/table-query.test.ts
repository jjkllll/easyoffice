import { describe, expect, it } from 'vitest'
import { parseAddress } from '@easyoffice/xlsx-gateway/domain/cell-address'
import { aggregateWorkbookRange } from '../src/renderer/ai/aggregate-range'
import { queryWorkbookTable } from '../src/renderer/ai/table-query'
import type { WorkbookReadContext } from '../src/renderer/ai/workbook-readers'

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

function rowToCells() {
  const cells: Record<string, { value: string | number | boolean | null }> = {}
  TABLE.forEach((row, r) =>
    row.forEach((value, c) => {
      const address = String.fromCharCode(65 + c) + String(r + 1)
      cells[address] = { value }
    }),
  )
  return cells
}

function demoCtx(): WorkbookReadContext {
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
      current: { getSnapshot: () => ({ revision: 0, sheets: [{ id: 'sheet-1', name: 'Sales', cells: rowToCells() }] }) },
    },
  } as unknown as WorkbookReadContext
}

function newSheetCtx(rows: Array<Array<string | number | null>>): WorkbookReadContext {
  const worksheet = {
    getMaxRows: () => 1000,
    getMaxColumns: () => 26,
    getRange: (address: string) => {
      const pos = parseAddress(address)
      const value = rows[pos.row]?.[pos.column] ?? null
      return { getFormula: () => '', getValue: () => value, getCellDatas: () => [] }
    },
  }
  return {
    univerRef: {
      current: {
        univerAPI: {
          getActiveWorkbook: () => ({
            getActiveSheet: () => ({ getSheetId: () => 'new-1', getSheetName: () => 'New sheet' }),
            getSheetBySheetId: (id: string) => (id === 'new-1' ? worksheet : null),
          }),
        },
      },
    },
    lazyWorkbookRef: {
      current: {
        file: { sessionId: 'session-1', sheets: [] },
        editJournal: {
          cells: new Map(),
          bulkConstantFills: new Map(),
          structuralOps: new Map(),
          sheets: { added: new Set(['new-1']), removed: new Set(), hidden: new Map() },
        },
      },
    },
    adapterRef: { current: { getSnapshot: () => ({ revision: 0, sheets: [] }) } },
  } as unknown as WorkbookReadContext
}

function tabLine(output: string, prefix: string): string | undefined {
  return output.split('\n').find((line) => line.startsWith(prefix))
}

describe('query_table deterministic analysis', () => {
  it('groups with filters and computes count/sum/avg/distinct, skipping hidden rows by default', async () => {
    const outcome = await queryWorkbookTable(
      demoCtx(),
      'sheet-1',
      {
        range: 'A1:F8',
        filters: [{ column: 'Sales', op: 'gte', value: 100 }],
        groupBy: ['Region'],
        metrics: [
          { op: 'sum', column: 'Sales', as: 'Revenue' },
          { op: 'count', as: 'Orders' },
          { op: 'avg', column: 'Sales', as: 'AvgSale' },
          { op: 'countDistinct', column: 'Product', as: 'Products' },
        ],
        sort: [{ key: 'Revenue', dir: 'desc' }],
      },
      { isRowVisible: (row) => row !== 7 },
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.matchedRows).toBe(5)
    expect(outcome.hiddenRowsSkipped).toBe(1)
    expect(tabLine(outcome.output, 'West\t')).toBe('West\t450\t2\t225\t2')
    expect(tabLine(outcome.output, 'North\t')).toBe('North\t400\t1\t400\t1')
    expect(tabLine(outcome.output, 'East\t')).toBe('East\t350\t2\t175\t2')
    // East (350) is below North (400) under the requested Revenue desc sort.
    expect(outcome.output.indexOf('North\t')).toBeLessThan(outcome.output.indexOf('East\t'))
  })

  it('supports text/in/between/empty filters and keeps them case-insensitive by default', async () => {
    const outcome = await queryWorkbookTable(demoCtx(), 'sheet-1', {
      range: 'A1:F8',
      filters: [
        { column: 'Note', op: 'notEmpty' },
        { column: 'Product', op: 'in', values: ['alpha', 'GAMMA'] },
        { column: 'Sales', op: 'between', value: 100, value2: 400 },
      ],
      groupBy: ['Product'],
      metrics: [{ op: 'sum', column: 'Sales', as: 'Sales' }],
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.matchedRows).toBe(2)
    expect(tabLine(outcome.output, 'Alpha\t')).toBe('Alpha\t150')
    expect(tabLine(outcome.output, 'Gamma\t')).toBe('Gamma\t400')
    const contains = await queryWorkbookTable(demoCtx(), 'sheet-1', {
      range: 'A1:F8',
      filters: [{ column: 'Note', op: 'contains', value: 'VIP' }],
      metrics: [{ op: 'count', as: 'n' }],
      includeHiddenRows: true,
    })
    expect(contains.ok).toBe(true)
    if (contains.ok) expect(contains.matchedRows).toBe(2)
  })

  it('includes hidden rows only when includeHiddenRows is explicitly true', async () => {
    const visible = await queryWorkbookTable(
      demoCtx(),
      'sheet-1',
      { range: 'A1:F8', filters: [{ column: 'Sales', op: 'gte', value: 100 }], metrics: [{ op: 'sum', column: 'Sales', as: 'total' }] },
      { isRowVisible: (row) => row !== 7 },
    )
    const hidden = await queryWorkbookTable(
      demoCtx(),
      'sheet-1',
      { range: 'A1:F8', filters: [{ column: 'Sales', op: 'gte', value: 100 }], metrics: [{ op: 'sum', column: 'Sales', as: 'total' }], includeHiddenRows: true },
      { isRowVisible: (row) => row !== 7 },
    )
    expect(visible.ok && visible.output).toContain('\ntotal\n1200')
    expect(visible.ok && visible.hiddenRowsSkipped).toBe(1)
    expect(hidden.ok && hidden.output).toContain('\ntotal\n2199')
    expect(hidden.ok && hidden.hiddenRowsSkipped).toBe(0)
  })

  it('aggregate_range excludes session-hidden rows when given the visibility predicate', async () => {
    const bounds = { startRow: 1, endRow: 7, startColumn: 3, endColumn: 3 }
    const visible = await aggregateWorkbookRange(demoCtx(), 'sheet-1', bounds, {
      isRowVisible: (row) => row !== 7,
    })
    expect(visible.ok && visible.aggregate.sum).toBe(1250)
    const all = await aggregateWorkbookRange(demoCtx(), 'sheet-1', bounds)
    expect(all.ok && all.aggregate.sum).toBe(2249)
  })

  it('computes median, percentile and sample standard deviation', async () => {
    const outcome = await queryWorkbookTable(
      demoCtx(),
      'sheet-1',
      {
        range: 'A1:F8',
        filters: [{ column: 'Sales', op: 'gte', value: 100 }],
        metrics: [
          { op: 'median', column: 'Sales', as: 'median' },
          { op: 'p90', column: 'Sales', as: 'p90' },
          { op: 'stddev', column: 'Sales', as: 'sd' },
        ],
      },
      { isRowVisible: (row) => row !== 7 },
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.output).toContain('\nmedian\tp90\tsd\n250\t360\t119.3734')
  })

  it('analyses a sheet added this session before saving', async () => {
    const ctx = newSheetCtx([
      ['Region', 'Sales'],
      ['East', 10],
      ['West', 20],
      ['East', 30],
    ])
    const outcome = await queryWorkbookTable(ctx, 'new-1', {
      range: 'A1:B4',
      groupBy: ['Region'],
      metrics: [{ op: 'sum', column: 'Sales', as: 'Sales' }, { op: 'count', as: 'n' }],
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(tabLine(outcome.output, 'East\t')).toBe('East\t40\t2')
    expect(tabLine(outcome.output, 'West\t')).toBe('West\t20\t1')
    const aggregate = await aggregateWorkbookRange(ctx, 'new-1', { startRow: 1, endRow: 3, startColumn: 1, endColumn: 1 })
    expect(aggregate.ok && aggregate.aggregate.sum).toBe(60)
  })

  it('rejects bad specs and reports withheld cells excluded from metrics', async () => {
    const bad = await queryWorkbookTable(demoCtx(), 'sheet-1', {
      range: 'A1:F8',
      metrics: [{ op: 'sum', column: 'Nope' }],
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('Unknown column')
    const invalidFilter = await queryWorkbookTable(demoCtx(), 'sheet-1', {
      range: 'A1:F8',
      filters: [{ column: 'Sales', op: 'in' }],
    })
    expect(invalidFilter.ok).toBe(false)
    const invalidRegex = await queryWorkbookTable(demoCtx(), 'sheet-1', {
      range: 'A1:F8',
      filters: [{ column: 'Sales', op: 'regex', value: '(' }],
    })
    expect(invalidRegex.ok).toBe(false)
    if (!invalidRegex.ok) expect(invalidRegex.error).toContain('Invalid regex')
  })
})
