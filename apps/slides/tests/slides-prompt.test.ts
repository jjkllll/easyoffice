import { describe, expect, it } from 'vitest'
import { runtimePreamble, withDecideTool, type AgentToolCall } from '@easyoffice/agent-core'
import { createSlidesSkill, SLIDES_DECIDE_TOOL, type DeckAccess } from '../src/renderer/ai/slides-skill'
import { SLIDES_WORKFLOW_GUIDE_IDS } from '../src/renderer/ai/slides-workflow-guides'
import { createFilesSkill } from '../src/renderer/ai/files-skill'
import { buildSkillQuestion, candidateSkills } from '@easyoffice/local-models'

const access = (): DeckAccess =>
  ({
    getSlides: () => [],
    getCurrent: () => 0,
    getSelectedIds: () => [],
    applySlide: () => {},
    applyDeck: () => {},
    fitWidthPx: 1280,
    decisionEnabled: () => true,
    decisionShadow: () => false,
  }) as unknown as DeckAccess
const disabledAccess = (): DeckAccess =>
  ({
    getSlides: () => [],
    getCurrent: () => 0,
    getSelectedIds: () => [],
    applySlide: () => {},
    applyDeck: () => {},
    fitWidthPx: 1280,
    decisionEnabled: () => false,
    decisionShadow: () => false,
  }) as unknown as DeckAccess

describe('Slides prompt budget and decision candidates', () => {
  it('keeps the composed system prompt within 3,000 characters with attachments', () => {
    const skill = createSlidesSkill(access())
    const files = createFilesSkill(() => [])
    const total =
      skill.systemPrompt.length +
      files.systemPrompt.length +
      runtimePreamble().length +
      // Worst-case language suffix (French is the longest AI_LANG_DIRECTIVES entry).
      121
    console.log('SLIDES-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(files.systemPrompt).toBe('')
    expect(files.buildContext?.()).toBe('')
  })

  it('moves attachment guidance into context with attachment:// placement', () => {
    const files = createFilesSkill(() => [
      { name: 'photo.png', ext: 'png', sizeBytes: 1234, path: '/tmp/photo.png' } as never,
    ])
    const ctx = files.buildContext?.() ?? ''
    expect(ctx).toContain('## Attachments')
    expect(ctx).toContain('attachment://')
    expect(ctx).toContain('photo.png')
  })

  it('omits the decide line when the local decision model is disabled, and keeps both under budget', () => {
    const on = createSlidesSkill(access())
    const off = createSlidesSkill(disabledAccess())
    expect(on.systemPrompt).toContain('decide(intent=')
    expect(off.systemPrompt).not.toContain('decide(intent=')
    const worst = (text: string) => text.length + runtimePreamble().length + 121
    expect(off.systemPrompt.length).toBeLessThanOrEqual(2100)
    expect(worst(off.systemPrompt)).toBeLessThanOrEqual(3000)
    expect(worst(on.systemPrompt)).toBeLessThanOrEqual(3000)
  })

  it('keeps the tool schema and workflow guides compact, with summaries in the catalog', async () => {
    const skill = createSlidesSkill(access())
    const tools = skill.tools.reduce(
      (n, tool) => n + JSON.stringify({ d: tool.description, s: tool.inputSchema }).length,
      0,
    )
    expect(tools).toBeLessThanOrEqual(13500)
    const load = skill.tools.find((tool) => tool.name === 'load_guide')!
    for (const id of SLIDES_WORKFLOW_GUIDE_IDS) expect(load.description).toContain(id)
    const guides = await skill.executeTool({
      id: 'g',
      name: 'load_guide',
      input: { guides: ['create', 'edit_script', 'media', 'print_style', 'data'] },
    })
    expect(guides.output).toContain('# Create workflow')
    expect(guides.output).not.toContain('{{')
  })

  it('adds a lightweight loaded-guides reminder that resets on demand', async () => {
    const skill = createSlidesSkill(access())
    expect(skill.buildContext?.() ?? '').not.toContain('<loaded-guides>')
    await skill.executeTool({
      id: 'g',
      name: 'load_guide',
      input: { guides: ['create', 'media'] },
    })
    expect(skill.buildContext?.() ?? '').toContain('<loaded-guides>create, media')
    skill.resetLoadedGuides()
    expect(skill.buildContext?.() ?? '').not.toContain('<loaded-guides>')
  })

  it('exposes only quick, wired candidates within the cap and keeps the question tiny', () => {
    const skills = candidateSkills('slides', { hasDocument: true, hasSelection: true })
    console.log('SLIDES-CANDIDATES', skills.map((s) => s.id).join(','))
    expect(skills.length).toBeLessThanOrEqual(10)
    const ids = skills.map((s) => s.id)
    for (const unwired of ['slides.deck.generate', 'slides.page.redesign', 'slides.media.generate', 'slides.media.analyze', 'slides.page.delete', 'slides.style.list', 'slides.style.save', 'slides.page.duplicate']) {
      expect(ids).not.toContain(unwired)
    }
    for (const skill of skills) expect(skill.when.length, skill.id).toBeLessThanOrEqual(80)
    const text = JSON.stringify(buildSkillQuestion(skills))
    console.log('SLIDES-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
  })

  it('advertises the decide tool only while the local decision model is enabled', () => {
    const base = createSlidesSkill(access())
    expect(base.tools.map((t) => t.name)).not.toContain('decide')
    const wrap = (enabled: boolean) =>
      withDecideTool(
        base,
        () => ({
          ...SLIDES_DECIDE_TOOL,
          executeTool: (call: AgentToolCall) => base.executeTool(call),
        }),
        () => enabled,
      )
    expect(wrap(true).tools.map((t) => t.name)).toContain('decide')
    expect(wrap(false).tools.map((t) => t.name)).not.toContain('decide')
  })
})
