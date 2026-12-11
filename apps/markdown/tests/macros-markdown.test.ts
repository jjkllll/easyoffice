import { describe, expect, it, vi } from 'vitest'
import { BUILTIN_MACROS, parseMacro } from '../../../packages/macros/src'
import { runMarkdownMacro, validateMarkdownMacro } from '../src/renderer/macros/host'

/** Markdown capability: catalog validation, dry run, and the no-editor guard. */

function macro() {
  const template = BUILTIN_MACROS.find((entry) => entry.file.startsWith('markdown/'))!
  const parsed = parseMacro(template.text, template.file)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.parsed.macro
}

function deps(editor: unknown = null) {
  return {
    getEditor: () => editor as never,
    getFrontmatter: () => '',
    setFrontmatter: vi.fn(),
  }
}

describe('markdown.quote-selection macro', () => {
  it('validates against the markdown catalog', () => {
    expect(validateMarkdownMacro(macro())).toEqual([])
  })

  it('validates ops on a dry run without touching an editor', async () => {
    const report = await runMarkdownMacro(macro(), deps(), { dryRun: true })
    expect(report.ok).toBe(true)
    expect(report.steps[0]?.summary).toMatch(/validated/)
  })

  it('fails with a clear message when no document is open', async () => {
    const report = await runMarkdownMacro(macro(), deps())
    expect(report.ok).toBe(false)
    expect(report.stop?.message).toMatch(/no markdown document/)
  })
})
