import { describe, expect, it } from 'vitest'
import { createCatalog } from '../src/catalog'
import { parseMacro } from '../src/parse'
import { validateMacro } from '../src/schema'
import { BUILTIN_MACROS } from '../src/templates'
import type { MacroDoc } from '../src/types'

const catalog = createCatalog([
  { id: 'docs.ops', version: 1, kind: 'docOps', label: 'document ops' },
  { id: 'sheets.ops', version: 1, kind: 'sheetOps', label: 'workbook ops' },
  { id: 'pdf.ops', version: 1, kind: 'pdfOps', label: 'pdf ops' },
  { id: 'markdown.ops', version: 1, kind: 'mdOps', label: 'markdown ops' },
  { id: 'html.ops', version: 1, kind: 'htmlOps', label: 'html ops' },
  { id: 'image.ops', version: 1, kind: 'imageOps', label: 'image ops' },
])

function macro(overrides: Partial<MacroDoc> = {}): MacroDoc {
  const base: MacroDoc = {
    id: 'docs.example',
    app: 'docs',
    name: 'Example',
    version: 1,
    scope: 'document',
    steps: [{ kind: 'docOps', ops: [{ op: 'setFont', target: { scope: 'document' } }] }],
  }
  return { ...base, ...overrides }
}

const issues = (doc: MacroDoc, allowAgent = false): string[] =>
  validateMacro(doc, { app: 'docs', catalog, allowAgent }).map((issue) => issue.at)

describe('validateMacro', () => {
  it('accepts the shipped template', () => {
    for (const template of BUILTIN_MACROS) {
      const parsed = parseMacro(template.text)
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) continue
      const crossApp = parsed.parsed.macro.app === 'any'
      expect(
        validateMacro(parsed.parsed.macro, {
          app: parsed.parsed.macro.app,
          catalog,
          ...(crossApp ? { allowCrossApp: true } : {}),
        }),
      ).toEqual([])
      expect(parsed.parsed.commentLines).toBeGreaterThan(0)
    }
  })

  it('rejects unknown top-level and step fields', () => {
    expect(issues(macro({ ...{ extra: true } } as Partial<MacroDoc>))).toContain('extra')
    expect(
      issues(macro({ steps: [{ kind: 'docOps', ops: [{ op: 'x' }], nope: 1 } as never] })),
    ).toContain('steps[0].nope')
  })

  it('rejects a macro for another app and cross-app macros', () => {
    expect(issues(macro({ app: 'sheets' }))).toContain('app')
    expect(issues(macro({ app: 'any' }))).toContain('app')
  })

  it('rejects an unknown or too-new capability requirement', () => {
    expect(issues(macro({ requires: ['docs.ops@9'] }))).toContain('requires[0]')
    expect(issues(macro({ requires: ['docs.nope@1'] }))).toContain('requires[0]')
  })

  it('refuses agent steps unless allowed', () => {
    const doc = macro({ steps: [{ kind: 'aiAgent', input: { prompt: 'x' } }] })
    expect(issues(doc)).toContain('steps[0].kind')
    expect(issues(doc, true)).toEqual([])
  })

  it('requires ops on ops steps and bounds timeouts', () => {
    expect(issues(macro({ steps: [{ kind: 'docOps' }] }))).toContain('steps[0].ops')
    expect(
      issues(macro({ steps: [{ kind: 'docOps', ops: [{ op: 'x' }], timeoutMs: 5 }] })),
    ).toContain('steps[0].timeoutMs')
  })
})
