import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '@easyoffice/agent-core'
import { createDocumentSkill } from '../src/renderer/ai/html-skill'
import { createHtmlSkillCore, AGENT_TOOLS } from '../src/renderer/ai/tools'
import { HTML_GUIDE_NAMES, loadHtmlGuides } from '../src/renderer/ai/guides'
import { createFilesSkill } from '../src/renderer/ai/files-skill'
import { createSearchSkill } from '../src/renderer/ai/search-skill'
import { aiLangDirective } from '../src/renderer/i18n/locale'
import { buildSkillQuestion, candidateSkills } from '../../../packages/local-models/src/skills'

describe('HTML prompt budget and guides', () => {
  it('keeps the composed system prompt within 3,000 characters', () => {
    const skill = createDocumentSkill({ getText: () => '' } as never)
    const files = createFilesSkill(() => [])
    const search = createSearchSkill()
    const total =
      runtimePreamble().length +
      skill.systemPrompt.length +
      files.systemPrompt.length +
      search.systemPrompt.length +
      // Worst-case language suffix (French is the longest directive).
      aiLangDirective('fr').length
    console.log('HTML-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('load_guide')
    expect(skill.systemPrompt).toContain('decide(intent=')
    expect(skill.systemPrompt).toContain('htmlnav://sid/N')
    expect(files.systemPrompt).toBe('')
    expect(search.systemPrompt).toBe('')
    expect(files.buildContext?.()).toBe('')
  })

  it('keeps detailed rules reachable through load_guide', async () => {
    for (const name of ['editing', 'design', 'new-page-restyle', 'images', 'citations']) {
      expect(HTML_GUIDE_NAMES, name).toContain(name)
    }
    const all = HTML_GUIDE_NAMES.map((name) => {
      const loaded = loadHtmlGuides([name])
      return loaded.ok ? loaded.content : ''
    }).join('\n')
    for (const anchor of [
      'str_replace `old` must match exactly once',
      '--brief-*',
      'docx_friendly=true',
      'attachment://<file name>',
      'htmlnav://sid/N',
    ]) expect(all).toContain(anchor)
    const core = createHtmlSkillCore({ getText: () => '', getMap: () => ({ elements: [], bySid: new Map() }) } as never)
    const out = await core.executeTool({ id: 'g', name: 'load_guide', input: { guides: ['images'] } })
    expect(out.isError).toBeFalsy()
    expect(out.output).toContain('generate_image')
    const bad = await core.executeTool({ id: 'g2', name: 'load_guide', input: { guides: ['nope'] } })
    expect(bad.isError).toBe(true)
    expect(bad.output).toContain('Unknown guide')
  })

  it('keeps every tool and adds load_guide', () => {
    const names = AGENT_TOOLS.map((t) => t.name)
    for (const name of ['get_outline', 'read_source', 'apply_ops', 'ask_clarification', 'plan_page', 'write_document', 'search_images', 'generate_image', 'load_guide']) {
      expect(names).toContain(name)
    }
  })

  it('keeps the decision question tiny and app-scoped', () => {
    const skills = candidateSkills('html', {})
    expect(skills.map((s) => s.id)).toEqual(['html.replace-text'])
    for (const skill of skills) expect(skill.when.length).toBeLessThanOrEqual(80)
    const text = JSON.stringify(buildSkillQuestion(skills))
    console.log('HTML-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
    expect(text).not.toContain('apply_ops')
  })
})
