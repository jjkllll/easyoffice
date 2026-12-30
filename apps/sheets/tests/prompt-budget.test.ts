import { describe, expect, it } from 'vitest'
import basePrompt from '../src/renderer/ai/prompts/base.md?raw'
import { runtimePreamble } from '@easyoffice/agent-core'
import {
  GUIDE_CATALOG,
  GUIDE_NAMES,
  loadGuides,
  loadedGuidesNote,
  resetLoadedGuides,
} from '../src/renderer/ai/guides'
import { WORKBOOK_TOOLS } from '../src/renderer/ai/tools'
import { buildSkillQuestion, candidateSkills } from '@easyoffice/local-models'
import { createFilesSkill } from '../src/renderer/ai/files-skill'
import { createMergeSkill } from '../src/renderer/ai/merge-skill'
import { createSearchSkill } from '../src/renderer/ai/search-skill'
import { createImageSkill } from '../src/renderer/ai/image-skill'
import { createWorkbookSkill } from '../src/renderer/ai/workbook-skill'

describe('Sheets prompt budget and guide coverage', () => {
  it('keeps the composed system prompt within 3,000 characters', () => {
    // Worst-case language suffix (French is the longest AI_LANG_DIRECTIVES entry).
    const baseTotal = (runtimePreamble() + basePrompt.trimEnd() + 'x'.repeat(121)).length
    console.log('SHEETS-SYSTEM-CHARS', baseTotal, 'base', basePrompt.length)
    expect(baseTotal).toBeLessThanOrEqual(3000)
    expect(basePrompt.length).toBeLessThanOrEqual(2200)
    expect(basePrompt).not.toContain('{{')
  })

  it('adds the decide routing line only while the local decision model is enabled', () => {
    const deps = { decisionEnabled: () => false } as never
    const disabled = createWorkbookSkill(deps)
    const enabled = createWorkbookSkill({ decisionEnabled: () => true } as never)
    expect(disabled.systemPrompt).not.toContain('decide(intent=')
    expect(enabled.systemPrompt).toContain('decide(intent=')
    const total = (runtimePreamble() + enabled.systemPrompt + 'x'.repeat(121)).length
    expect(total).toBeLessThanOrEqual(3000)
  })

  it('keeps attachment/merge/search/image guidance out of the system prompt', () => {
    const files = createFilesSkill(() => [])
    const merge = createMergeSkill({
      getAttachments: () => [],
      mergePaths: async () => ({}) as never,
    })
    const search = createSearchSkill()
    const image = createImageSkill(() => true)
    for (const skill of [files, merge, search, image]) expect(skill.systemPrompt).toBe('')
    expect(files.buildContext?.()).toBe('')
    expect(merge.buildContext?.()).toBe('')
  })

  it('moves the long workbook handbooks out of the base prompt into guides', () => {
    for (const name of ['workflow', 'operations', 'output', 'discipline']) {
      expect(GUIDE_NAMES, name).toContain(name)
      expect(GUIDE_CATALOG[name]!.content.trim().length, name).toBeGreaterThan(100)
    }
    expect(GUIDE_CATALOG.workflow!.content).toContain('Batching rule')
    expect(GUIDE_CATALOG.discipline!.content).toContain('Never fabricate data')
    expect(GUIDE_CATALOG.output!.content).toContain('print_document')
    expect(GUIDE_CATALOG.operations!.content).toContain('Operations overview')
    expect(basePrompt).toContain('load_guide')
    expect(basePrompt).toContain('sheetnav://C42')
  })

  it('keeps the guide catalog and large tool descriptions compact', () => {
    const size = (tool: { description?: string; inputSchema?: unknown }) =>
      JSON.stringify({ d: tool.description, s: tool.inputSchema }).length
    const load = WORKBOOK_TOOLS.find((t) => t.name === 'load_guide')!
    const propose = WORKBOOK_TOOLS.find((t) => t.name === 'propose_operations')!
    expect(size(load)).toBeLessThanOrEqual(1700)
    expect(size(propose)).toBeLessThanOrEqual(1600)
  })

  it('uses the current read_sheet_features name and marks cross-skill image tools', () => {
    const names = new Set(WORKBOOK_TOOLS.map((t) => t.name))
    expect(names.has('read_sheet_features')).toBe(true)
    const guideText = Object.values(GUIDE_CATALOG).map((g) => g.content).join('\n')
    expect(guideText).toContain('read_sheet_features')
    expect(guideText).not.toContain('get_sheet_features')
    expect(guideText).toContain('image_search')
    expect(guideText).toContain('generate_image')
  })

  it('remembers loaded guides for a lightweight reminder and clears them on reset', () => {
    resetLoadedGuides()
    expect(loadedGuidesNote()).toBe('')
    const loaded = loadGuides(['writing', 'formatting'])
    expect(loaded.ok).toBe(true)
    expect(loadedGuidesNote()).toContain('writing, formatting')
    resetLoadedGuides()
    expect(loadedGuidesNote()).toBe('')
  })

  it('preserves every workbook tool', () => {
    expect(WORKBOOK_TOOLS).toHaveLength(21)
    const names = WORKBOOK_TOOLS.map((t) => t.name)
    for (const name of [
      'get_workbook_context',
      'read_range',
      'aggregate_range',
      'query_table',
      'query_sql',
      'run_analysis_script',
      'run_python_analysis',
      'load_guide',
      'propose_operations',
      'print_document',
      'find_replace',
      'create_document',
    ])
      expect(names).toContain(name)
  })

  it('keeps the local decision-model ordering prompt tiny and app-scoped', () => {
    const skills = candidateSkills('sheets', { hasWorkbook: true })
    expect(skills.length).toBeLessThanOrEqual(10)
    expect(skills.map((s) => s.id)).toEqual(expect.arrayContaining([
      'sheets.freeze-header',
      'sheets.header-format',
      'sheets.text.format',
      'sheets.number-format',
      'sheets.alignment',
      'sheets.find-replace',
    ]))
    for (const skill of skills) expect(skill.when.length, skill.id).toBeLessThanOrEqual(80)
    const question = buildSkillQuestion(skills)
    const text = JSON.stringify(question)
    console.log('SHEETS-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
    expect(text).not.toContain('# Workflow')
    expect(text).not.toContain('load_guide')
  })
})
