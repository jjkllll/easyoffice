import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '@easyoffice/agent-core'
import { createPdfSkill } from '../src/renderer/ai/pdf-skill'
import { AGENT_TOOLS, executePdfTool } from '../src/renderer/ai/tools'
import type { PdfAiDeps } from '../src/renderer/ai/tools'
import { PDF_GUIDE_NAMES, pdfGuideCatalogSummary, loadPdfGuides } from '../src/renderer/ai/guides'
import { aiLangDirective } from '../src/renderer/i18n/locale'
import { buildSkillQuestion, candidateSkills } from '@easyoffice/local-models'

function makeDeps(over: Partial<PdfAiDeps> = {}): PdfAiDeps {
  return new Proxy(
    {
      fileName: () => 'doc.pdf',
      pageCount: () => 3,
      currentPage: () => 2,
      readOnly: () => false,
      selection: () => null,
      pendingSummary: () => '',
      annotationSummary: () => '',
      metadata: () => ({}),
      outline: () => null,
      imageGenAvailable: () => true,
      decisionEnabled: () => true,
      ...over,
    } as Record<string, unknown>,
    {
      get(target, prop: string) {
        if (prop in target) return target[prop]
        return () => {
          throw new Error(`unexpected deps call: ${prop}`)
        }
      },
    },
  ) as unknown as PdfAiDeps
}

describe('PDF prompt budget and guides', () => {
  it('keeps the composed system prompt within 3,000 characters', () => {
    const skill = createPdfSkill(makeDeps())
    const total = (runtimePreamble() + skill.systemPrompt + aiLangDirective('fr')).length
    console.log('PDF-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('load_guide')
    expect(skill.systemPrompt).toContain('decide(intent=')
    expect(skill.systemPrompt).toContain('pdfnav://page/N')
  })

  it('omits the decide line when local decision is disabled, and keeps both states under budget', () => {
    const on = createPdfSkill(makeDeps())
    const off = createPdfSkill(makeDeps({ decisionEnabled: () => false }))
    expect(on.systemPrompt).toContain('decide(intent=')
    expect(off.systemPrompt).not.toContain('decide(intent=')
    const worst = (text: string) => runtimePreamble().length + text.length + 121
    expect(off.systemPrompt.length).toBeLessThanOrEqual(2100)
    expect(worst(off.systemPrompt)).toBeLessThanOrEqual(3000)
    expect(worst(on.systemPrompt)).toBeLessThanOrEqual(3000)
  })

  it('keeps the tool schema compact, exposes guide enum and adds a loaded-guides reminder', async () => {
    const skill = createPdfSkill(makeDeps())
    const tools = AGENT_TOOLS.reduce(
      (n, tool) => n + JSON.stringify({ d: tool.description, s: tool.inputSchema }).length,
      0,
    )
    expect(tools).toBeLessThanOrEqual(31500)
    const load = AGENT_TOOLS.find((tool) => tool.name === 'load_guide')!
    const items = (load.inputSchema.properties as { guides: { items: { enum?: string[] } } })
      .guides.items
    expect(items.enum).toEqual(PDF_GUIDE_NAMES)
    for (const name of PDF_GUIDE_NAMES) expect(load.description).toContain(name)
    const good = await skill.executeTool({
      id: 'g',
      name: 'load_guide',
      input: { guides: ['text-edit', 'ops', 'review'] },
    })
    expect(good.output).toContain('edit_text')
    expect(good.output).toContain('rotatePages')
    const context = skill.buildContext?.() ?? ''
    expect(context).toContain('<loaded-guides>')
    for (const name of ['text-edit', 'ops', 'review']) expect(context).toContain(name)
    skill.resetLoadedGuides()
    expect(skill.buildContext?.() ?? '').not.toContain('<loaded-guides>')
  })

  it('moves the image-off note and detailed rules to context/guides', () => {
    const skill = createPdfSkill(makeDeps({ imageGenAvailable: () => false }))
    expect(skill.systemPrompt).not.toContain('generate_image is currently unavailable')
    expect(skill.systemPrompt).not.toContain('set_watermark stamps')
    expect(skill.buildContext?.()).toContain('generate_image is currently unavailable')
    for (const name of [
      'reading',
      'text-edit',
      'markup',
      'notes',
      'images',
      'forms',
      'pages',
      'watermark-hf',
      'output',
      'review',
    ]) {
      expect(PDF_GUIDE_NAMES, name).toContain(name)
    }
    const all = PDF_GUIDE_NAMES.map((n) => {
      const loaded = loadPdfGuides([n])
      return loaded.ok ? loaded.content : ''
    }).join('\n')
    expect(all).toContain('set_watermark')
    expect(all).toContain('find_sensitive_info')
    expect(all).toContain('Never leave a placeholder')
    expect(all).toContain('setFormValue')
  })

  it('keeps every existing tool plus load_guide and rejects unknown guides', async () => {
    expect(AGENT_TOOLS).toHaveLength(50)
    const names = AGENT_TOOLS.map((t) => t.name)
    for (const name of [
      'print_document',
      'save_as',
      'find_replace',
      'read_pages',
      'search_text',
      'apply_ops',
      'insert_text',
      'edit_block',
      'crop_pages',
      'split_pdf',
      'set_watermark',
      'set_header_footer',
      'create_document',
      'load_guide',
    ])
      expect(names).toContain(name)
    const bad = await executePdfTool(makeDeps(), {
      id: 'g',
      name: 'load_guide',
      input: { guides: ['nope'] },
    })
    expect(bad.isError).toBe(true)
    expect(bad.output).toContain('Unknown guide')
    const good = await executePdfTool(makeDeps(), {
      id: 'g2',
      name: 'load_guide',
      input: { guides: ['images'] },
    })
    expect(good.isError).toBeFalsy()
    expect(good.output).toContain('replace_image')
    expect(pdfGuideCatalogSummary()).toContain('text-edit')
  })

  it('keeps the local decision-model ordering prompt tiny and app-scoped', () => {
    const skills = candidateSkills('pdf', { hasPdf: true })
    expect(skills.map((s) => s.id)).toEqual(expect.arrayContaining(['pdf.rotate-all', 'pdf.rotate-pages', 'pdf.delete-pages']))
    for (const skill of skills) expect(skill.when.length, skill.id).toBeLessThanOrEqual(80)
    const text = JSON.stringify(buildSkillQuestion(skills))
    console.log('PDF-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
    expect(text).not.toContain('text-edit')
  })
})
