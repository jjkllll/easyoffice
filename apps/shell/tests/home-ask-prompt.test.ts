import { describe, expect, it } from 'vitest'
import {
  composeSkills,
  createAttachmentsSkill,
  createCliSkill,
  createDocumentSkill,
  createKnowledgeBaseSkill,
  createWebSkill,
  runtimePreamble,
  KB_GUIDE,
  withoutSystemPrompt,
  type KbSummary,
} from '@easyoffice/agent-core'
import { createLocalModelsSkill } from '../src/renderer/src/local-models-skill'
import {
  createHomeAssistantSkill,
  HOME_ASSISTANT_INTRO,
  HOME_EXTRA_GUIDES,
} from '../src/renderer/src/home-assistant'

const summary: KbSummary = {
  sources: 1, documents: 2, chunks: 10, embedded: 10, pending: 0, failed: 0, embeddingState: 'ready',
}

function buildSkills(
  guideDelivery: 'context' | 'tool',
  skills: Array<{ name: string; description: string }> = [{ name: 'report-writer', description: 'Write a report from sources' }],
) {
  const cli = createCliSkill({
    context: () => ({ workDir: '/tmp/work', outDir: '/tmp/out' }),
    run: async () => ({ ok: true } as never),
    extraGuides: HOME_EXTRA_GUIDES,
  } as never)
  const files = createAttachmentsSkill({ list: () => [], read: async () => ({ text: '', totalChars: 0, offset: 0 }) } as never)
  const doc = createDocumentSkill({ create: async () => ({ path: '/tmp/x.docx' }) })
  const kb = createKnowledgeBaseSkill({
    summary: () => summary,
    search: async () => [],
    read: async () => ({ text: '', totalChars: 0, offset: 0 }),
    guideDelivery,
  })
  const local = createLocalModelsSkill()
  const web = createWebSkill({ search: async () => ({ results: [] }), fetch: async () => ({ ok: false }) })
  const assistant = createHomeAssistantSkill({
    kbSummary: () => summary,
    webAvailable: () => true,
    skills: () => skills,
    searchFiles: async () => ({ hits: [], total: 0 }),
    readFile: async () => ({ ok: false, error: 'no' }),
    loadSkill: async () => 'body',
    readSkillResource: async () => ({ ok: false, error: 'none' }),
    rememberMemory: async (content) => ({ ok: true, entry: { id: 'm1', content } }),
    recallMemory: async () => [],
    forgetMemory: async () => ({ ok: true }),
    writeFile: async () => ({ ok: false, error: 'none' }),
    editFile: async () => ({ ok: false, error: 'none' }),
    copyFile: async () => ({ ok: false, error: 'none' }),
    viewDocument: async () => ({ ok: false, error: 'none' }),
    transcribeAudio: async () => ({ ok: false, error: 'none' }),
    askUser: async () => ({ cancelled: true }),
    runJs: async () => ({ ok: false, error: 'none' }),
  })
  return composeSkills('home-ask', HOME_ASSISTANT_INTRO, [
    kb,
    files,
    withoutSystemPrompt(doc),
    withoutSystemPrompt(cli),
    withoutSystemPrompt(local),
    web,
    assistant,
  ])
}

describe('Home AI Assistant composed prompt', () => {
  it('keeps the system prompt including the local-models skill within 3,000 characters', () => {
    const skill = buildSkills('tool')
    const total = runtimePreamble().length + skill.systemPrompt.length
    console.log('HOME-ASSISTANT-COMPOSED-ALL', total)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('general-purpose desktop assistant')
    expect(skill.systemPrompt).toContain('web_search')
    expect(skill.systemPrompt).toContain('load_skill')
    expect(skill.systemPrompt).toContain('report-writer')
    expect(skill.systemPrompt).toContain('local_models_*')
    // unified capability architecture: legacy per-skill prompt blocks are suppressed
    expect(skill.systemPrompt).not.toContain('## Creating documents')
    expect(skill.systemPrompt).not.toContain('## Building documents with easyoffice')
    expect(skill.systemPrompt).toContain('## Operating principles')
    expect(skill.systemPrompt).toContain('## Capabilities in this turn')
    expect(skill.systemPrompt.indexOf('## Operating principles')).toBeLessThan(
      skill.systemPrompt.indexOf('## Capabilities in this turn'),
    )
  })

  it('still fits the budget with a full installed-skill index', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `skill-${i}`, description: 'd'.repeat(200) }))
    const skill = buildSkills('tool', many)
    const total = runtimePreamble().length + skill.systemPrompt.length
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('via list_skills')
  })

  it('does not attach the knowledge-base guide to ordinary turns', () => {
    const skill = buildSkills('tool')
    const context = skill.buildContext?.() ?? ''
    expect(context).not.toContain('## Knowledge base')
    expect(context).not.toContain('Call search_knowledge_base')
    // editors keep the guide in context
    const editorSkill = buildSkills('context')
    expect(editorSkill.buildContext?.() ?? '').toContain('## Knowledge base')
  })

  it('loads the knowledge-base and web guides on demand through load_guide', async () => {
    const skill = buildSkills('tool')
    const kbGuide = await skill.executeTool({ id: '1', name: 'load_guide', input: { domain: 'knowledge-base' } })
    expect(kbGuide.isError).toBeFalsy()
    expect(kbGuide.output).toContain(KB_GUIDE.split('\n')[0]!)
    const webGuide = await skill.executeTool({ id: '2', name: 'load_guide', input: { domain: 'web' } })
    expect(webGuide.isError).toBeFalsy()
    expect(webGuide.output).toContain('Web research')
    const bad = await skill.executeTool({ id: '3', name: 'load_guide', input: { domain: 'nope' } })
    expect(bad.isError).toBe(true)
  })
})