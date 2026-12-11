import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runPdfMacro, validatePdfMacro } from '../src/renderer/macros/host'

/** The PDF capability: $all page expansion, one apply, dry run, guards. */

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.startsWith('pdf/'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

describe('pdf.rotate-all macro', () => {
  it('validates against the pdf catalog', () => {
    expect(validatePdfMacro(macro())).toEqual([])
  })

  it('expands $all and applies once with a numeric direction', async () => {
    const applyOps = vi.fn(() => ({ ok: true }))
    const report = await runPdfMacro(
      macro(),
      { applyOps, pageCount: () => 3 },
      { inputs: { dir: '90' } },
    )
    expect(report.ok).toBe(true)
    expect(applyOps).toHaveBeenCalledTimes(1)
    const ops = applyOps.mock.calls[0]![0] as unknown as Array<{
      op: string
      pages: number[]
      dir: number
    }>
    expect(ops[0]?.op).toBe('rotatePages')
    expect(ops[0]?.pages).toEqual([1, 2, 3])
    expect(ops[0]?.dir).toBe(90)
    expect(report.changed).toBe(1)
  })

  it('uses the dry-run validator when one is supplied', async () => {
    const applyOps = vi.fn(() => ({ ok: true }))
    const dryRun = vi.fn(() => ({ ok: true }))
    const report = await runPdfMacro(
      macro(),
      { applyOps, dryRun, pageCount: () => 2 },
      { dryRun: true, inputs: { dir: '180' } },
    )
    expect(report.ok).toBe(true)
    expect(dryRun).toHaveBeenCalledTimes(1)
    expect(applyOps).not.toHaveBeenCalled()
  })

  it('reports a rejected batch', async () => {
    const report = await runPdfMacro(
      macro(),
      {
        applyOps: () => ({ ok: false, reason: 'at least one page must remain' }),
        pageCount: () => 1,
      },
      { inputs: { dir: '90' } },
    )
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toBe('at least one page must remain')
  })
})
