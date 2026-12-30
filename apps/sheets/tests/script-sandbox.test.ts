import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkbookReadContext } from '../src/renderer/ai/workbook-readers'

const worker = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../src/renderer/ai/script-worker', () => ({ runScriptInWorker: worker.run }))

import {
  MAX_SCRIPT_CHARS,
  formatScriptValue,
  normalizeScriptResult,
  runWorkbookScript,
} from '../src/renderer/ai/script-sandbox'

const TABLE = [
  ['Region', 'Product', 'Sales', 'Note'],
  ['East', 'Alpha', 100, null],
  ['East', 'Beta', 250, 'vip'],
  ['West', 'Alpha', 150, 'new'],
  ['West', 'Beta', 300, null],
  ['East', 'Alpha', 999, 'hidden'],
] as const

function demoCtx(): WorkbookReadContext {
  const cells: Record<string, { value: string | number | boolean | null }> = {}
  TABLE.forEach((row, r) => row.forEach((value, c) => {
    cells[String.fromCharCode(65 + c) + String(r + 1)] = { value }
  }))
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
    adapterRef: { current: { getSnapshot: () => ({ revision: 0, sheets: [{ id: 'sheet-1', name: 'Sales', cells }] }) } },
  } as unknown as WorkbookReadContext
}

beforeEach(() => {
  worker.run.mockReset()
})

describe('normalizeScriptResult', () => {
  it('normalizes explicit columns/rows, arrays of objects, row arrays and scalars', () => {
    expect(normalizeScriptResult({ columns: ['Region', 'total'], rows: [['East', 350]] }, 10)).toEqual({
      columns: ['Region', 'total'],
      rows: [['East', 350]],
      truncated: false,
    })
    expect(normalizeScriptResult([{ Region: 'West', total: 450 }, { Region: 'East', total: 350 }], 10)).toEqual({
      columns: ['Region', 'total'],
      rows: [['West', 450], ['East', 350]],
      truncated: false,
    })
    expect(normalizeScriptResult([[1, 2], [3, 4]], 10).columns).toEqual(['col_1', 'col_2'])
    expect(normalizeScriptResult(42, 10)).toEqual({ columns: ['value'], rows: [[42]], truncated: false })
  })

  it('truncates rows and reports truncation', () => {
    const result = normalizeScriptResult({ columns: ['n'], rows: [[1], [2], [3]] }, 2)
    expect(result.rows).toEqual([[1], [2]])
    expect(result.truncated).toBe(true)
  })
})

describe('runWorkbookScript', () => {
  it('passes visible typed rows to the worker and formats the returned table', async () => {
    worker.run.mockResolvedValue({ ok: true, result: { columns: ['Region', 'total'], rows: [['West', 450], ['East', 350]] } })
    const outcome = await runWorkbookScript(
      demoCtx(),
      { script: 'return {columns:[],rows:[]}', range: 'A1:D6', limit: 10 },
      { isRowVisible: (_sheetId, row) => row !== 5 },
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const call = worker.run.mock.calls[0]!
    const tables = call[0] as Record<string, { columns: string[]; rows: unknown[][] }>
    expect(tables.data!.columns).toEqual(['Region', 'Product', 'Sales', 'Note'])
    expect(tables.data!.rows).toEqual([
      ['East', 'Alpha', 100, null],
      ['East', 'Beta', 250, 'vip'],
      ['West', 'Alpha', 150, 'new'],
      ['West', 'Beta', 300, null],
    ])
    expect(call[2]).toBe(10_000)
    expect(outcome.output).toContain('Local JavaScript analysis')
    expect(outcome.output).toContain('Region\ttotal\nWest\t450')
    expect(outcome.tables[0]).toMatchObject({ name: 'data', rows: 4, hiddenRowsSkipped: 1 })
  })

  it('returns worker failures and missing returns as tool errors', async () => {
    worker.run.mockResolvedValueOnce({ ok: false, error: 'ReferenceError: bad is not defined' })
    const failed = await runWorkbookScript(demoCtx(), { script: 'bad()', range: 'A1:D5' })
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toContain('ReferenceError')
    worker.run.mockResolvedValueOnce({ ok: true, result: undefined })
    const empty = await runWorkbookScript(demoCtx(), { script: 'const x = 1', range: 'A1:D5' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error).toContain('returned no value')
  })

  it('validates input before running the worker', async () => {
    const noScript = await runWorkbookScript(demoCtx(), { script: '   ', range: 'A1:D5' })
    expect(noScript.ok).toBe(false)
    const long = await runWorkbookScript(demoCtx(), { script: 'x'.repeat(MAX_SCRIPT_CHARS + 1), range: 'A1:D5' })
    expect(long.ok).toBe(false)
    const noTables = await runWorkbookScript(demoCtx(), { script: 'return 1' })
    expect(noTables.ok).toBe(false)
    const badName = await runWorkbookScript(demoCtx(), {
      script: 'return 1',
      range: 'A1:D5',
      tables: [{ name: 'bad name', range: 'A1:D2' }],
    })
    expect(badName.ok).toBe(false)
    expect(worker.run).not.toHaveBeenCalled()
  })
})

describe('formatScriptValue', () => {
  it('formats numbers/booleans/nulls and escapes text', () => {
    expect(formatScriptValue(null)).toBe('')
    expect(formatScriptValue(1234.56789)).toBe('1234.5679')
    expect(formatScriptValue(true)).toBe('true')
    expect(formatScriptValue('a\tb\nc')).toBe('a\\tb\\nc')
  })
})
