import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '@easyoffice/agent-core'
import { createMarkdownSkill } from '../src/renderer/ai/markdown-skill'
import { AGENT_TOOLS, executeTool } from '../src/renderer/ai/tools'
import { MARKDOWN_GUIDE_NAMES, loadMarkdownGuides } from '../src/renderer/ai/guides'
import { createSearchSkill } from '../src/renderer/ai/search-skill'
import { aiLangDirective } from '../src/renderer/i18n/locale'
import { buildSkillQuestion, candidateSkills } from '../../../packages/local-models/src/skills'

describe('Markdown prompt budget and guides', () => {
  it('keeps the composed system prompt within 3,000 characters and free of CJK', () => {
    const skill = createMarkdownSkill(() => null)
    const search = createSearchSkill()
    const total =
      runtimePreamble().length +
      skill.systemPrompt.length +
      search.systemPrompt.length +
      // Worst-case language suffix (French is the longest directive).
      aiLangDirective('fr').length
    console.log('MD-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('load_guide')
    expect(skill.systemPrompt).toContain('decide(intent=')
    expect(skill.systemPrompt).toContain('generate_mindmap')
    expect(search.systemPrompt).toBe('')
    for (const line of skill.systemPrompt.split('\n')) {
      expect(line, line).not.toMatch(/[\u3400-\u9FFF\uF900-\uFAFF]/)
    }
  })

  it('keeps detailed rules reachable through load_guide', async () => {
    for (const name of ['markdown-syntax', 'editing', 'images', 'frontmatter', 'template', 'writing', 'mindmap', 'citations']) {
      expect(MARKDOWN_GUIDE_NAMES, name).toContain(name)
    }
    const all = MARKDOWN_GUIDE_NAMES.map((name) => {
      const loaded = loadMarkdownGuides([name])
      return loaded.ok ? loaded.content : ''
    }).join('\n')
    for (const anchor of [
      'Never emit raw HTML',
      'target "selection"',
      'setFrontmatter',
      '{{curly names}}',
      'write_document',
      'generate_mindmap',
      'mdnav://block/N',
    ]) expect(all).toContain(anchor)
    const fakeEditor = { state: { doc: { childCount: 0 } } } as never
    const out = await executeTool(fakeEditor, { id: 'g', name: 'load_guide', input: { guides: ['images'] } })
    expect(out.isError).toBeFalsy()
    expect(out.output).toContain('image_search')
    const bad = await executeTool(fakeEditor, { id: 'g2', name: 'load_guide', input: { guides: ['nope'] } })
    expect(bad.isError).toBe(true)
    expect(bad.output).toContain('Unknown guide')
  })

  it('keeps every tool and adds load_guide', () => {
    const names = AGENT_TOOLS.map((t) => t.name)
    for (const name of ['get_document_context', 'read_blocks', 'apply_ops', 'write_document', 'image_search', 'insert_image', 'generate_image', 'read_frontmatter', 'generate_mindmap', 'load_guide']) {
      expect(names).toContain(name)
    }
  })

  it('keeps the decision question tiny and app-scoped', () => {
    const skills = candidateSkills('markdown', { hasSelection: true })
    expect(skills.map((s) => s.id)).toEqual(['markdown.quote'])
    for (const skill of skills) expect(skill.when.length).toBeLessThanOrEqual(80)
    const text = JSON.stringify(buildSkillQuestion(skills))
    console.log('MD-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
    expect(text).not.toContain('apply_ops')
  })
})
