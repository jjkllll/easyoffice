import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runSheetsMacro, validateSheetsMacro } from '../src/renderer/macros/host'

/** The workbook capability: $active resolution, one batch apply, dry run, guards. */

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.startsWith('sheets/'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

describe('sheets.header-format macro', () => {
  it('validates against the sheets catalog', () => {
    expect(validateSheetsMacro(macro())).toEqual([])
  })

  it('resolves $active and applies the batch once', async () => {
    const applyOps = vi.fn(async (_ops: readonly unknown[]) => ({ ok: true }))
    const report = await runSheetsMacro(
      macro(),
      { applyOps, activeSheetId: () => 'sheet-1' },
      { inputs: { range: 'A1:D1' } },
    )
    expect(report.ok).toBe(true)
    expect(applyOps).toHaveBeenCalledTimes(1)
    const ops = (applyOps.mock.calls[0]![0] ?? []) as unknown as Array<{
      op: string
      sheetId: string
      range?: string
    }>
    expect(ops.map((op) => op.op)).toEqual(['format_range', 'set_freeze'])
    expect(ops[0]?.sheetId).toBe('sheet-1')
    expect(ops[0]?.range).toBe('A1:D1')
    expect(report.changed).toBe(2)
  })

  it('reports a rejected batch', async () => {
    const report = await runSheetsMacro(
      macro(),
      {
        applyOps: async () => ({ ok: false, reason: 'range not loaded' }),
        activeSheetId: () => 's',
      },
      { inputs: { range: 'A1:D1' } },
    )
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toBe('range not loaded')
  })

  it('does not touch the workbook on a dry run', async () => {
    const applyOps = vi.fn(async () => ({ ok: true }))
    const report = await runSheetsMacro(
      macro(),
      { applyOps, activeSheetId: () => 's' },
      { dryRun: true, inputs: { range: 'A1:D1' } },
    )
    expect(report.ok).toBe(true)
    expect(applyOps).not.toHaveBeenCalled()
  })

  it('fails when no worksheet is active', async () => {
    const report = await runSheetsMacro(
      macro(),
      { applyOps: async () => ({ ok: true }), activeSheetId: () => undefined },
      { inputs: { range: 'A1:D1' } },
    )
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toMatch(/active worksheet/)
  })
})
