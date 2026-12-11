import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runHtmlMacro, validateHtmlMacro } from '../src/renderer/macros/host'

/** HTML capability: catalog validation, one apply, dry run, error mapping. */

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.startsWith('html/'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

const access = (result: unknown = { ok: true, ranges: [] }) => ({ applyOps: vi.fn(() => result) })

describe('html.replace-text macro', () => {
  it('validates against the html catalog', () => {
    expect(validateHtmlMacro(macro())).toEqual([])
  })

  it('applies one interpolated str_replace batch', async () => {
    const doc = access()
    const report = await runHtmlMacro(
      macro(),
      { access: doc as never },
      {
        inputs: { old: '旧文案', new: '新文案' },
      },
    )
    expect(report.ok).toBe(true)
    expect(doc.applyOps).toHaveBeenCalledTimes(1)
    const ops = doc.applyOps.mock.calls[0]![0] as unknown as Array<Record<string, string>>
    expect(ops[0]).toEqual({ op: 'str_replace', old: '旧文案', new: '新文案' })
  })

  it('does not touch the document on a dry run', async () => {
    const doc = access()
    const report = await runHtmlMacro(
      macro(),
      { access: doc as never },
      {
        dryRun: true,
        inputs: { old: 'a', new: 'b' },
      },
    )
    expect(report.ok).toBe(true)
    expect(doc.applyOps).not.toHaveBeenCalled()
  })

  it('surfaces compile errors', async () => {
    const doc = access({
      ok: false,
      errors: [{ index: 0, kind: 'not_found', message: 'no match' }],
    })
    const report = await runHtmlMacro(
      macro(),
      { access: doc as never },
      {
        inputs: { old: 'a', new: 'b' },
      },
    )
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toBe('no match')
  })
})
