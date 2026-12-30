import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkbookReadContext } from '../src/renderer/ai/workbook-readers'

const worker = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock('../src/renderer/ai/python-worker-client', () => ({
  PYTHON_TIMEOUT_MS: 60_000,
  runPythonInWorker: worker.run,
}))

import { MAX_SCRIPT_CHARS } from '../src/renderer/ai/script-sandbox'
import { runWorkbookPython } from '../src/renderer/ai/python-sandbox'

const TABLE = [
  ['Region', 'Sales'],
  ['East', 100],
  ['East', 250],
  ['West', 150],
  ['East', 999],
] as const

function demoCtx(): WorkbookReadContext {
  const cells: Record<string, { value: string | number }> = {}
  TABLE.forEach((row, r) => row.forEach((value, c) => {
    cells[String.fromCharCode(65 + c) + String(r + 1)] = { value }
  }))
  return {
    univerRef: { current: { univerAPI: { getActiveWorkbook: () => ({ getActiveSheet: () => ({ getSheetId: () => 'sheet-1' }), getSheetBySheetId: () => null }) } } },
    lazyWorkbookRef: { current: null },
    adapterRef: { current: { getSnapshot: () => ({ revision: 0, sheets: [{ id: 'sheet-1', name: 'Sales', cells }] }) } },
  } as unknown as WorkbookReadContext
}

beforeEach(() => worker.run.mockReset())

describe('runWorkbookPython', () => {
  it('passes visible tables to Pyodide and formats the returned rows', async () => {
    worker.run.mockResolvedValue({ ok: true, result: { columns: ['Region', 'total'], rows: [['East', 350], ['West', 150]] } })
    const outcome = await runWorkbookPython(
      demoCtx(),
      { range: 'A1:B5', script: 'df = frames["data"]\nreturn df' },
      { isRowVisible: (_sheet, row) => row !== 4 },
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const call = worker.run.mock.calls[0]!
    const tables = call[0] as Record<string, { columns: string[]; rows: unknown[][] }>
    expect(tables.data!.columns).toEqual(['Region', 'Sales'])
    expect(tables.data!.rows).toEqual([['East', 100], ['East', 250], ['West', 150]])
    expect(outcome.output).toContain('Local Python analysis')
    expect(outcome.output).toContain('Region\ttotal\nEast\t350')
    expect(outcome.tables[0]).toMatchObject({ name: 'data', rows: 3, hiddenRowsSkipped: 1 })
    expect(outcome.table).toEqual({ columns: ['Region', 'total'], rows: [['East', 350], ['West', 150]] })
  })

  it('surfaces worker errors and validates input', async () => {
    worker.run.mockResolvedValueOnce({ ok: false, error: 'SyntaxError: invalid syntax' })
    const failed = await runWorkbookPython(demoCtx(), { range: 'A1:B5', script: 'bad python' })
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toContain('SyntaxError')
    const empty = await runWorkbookPython(demoCtx(), { range: 'A1:B5', script: ' ' })
    expect(empty.ok).toBe(false)
    const long = await runWorkbookPython(demoCtx(), { range: 'A1:B5', script: 'x'.repeat(MAX_SCRIPT_CHARS + 1) })
    expect(long.ok).toBe(false)
    expect(worker.run).toHaveBeenCalledTimes(1)
  })
})
