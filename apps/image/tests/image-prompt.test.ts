import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '@easyoffice/agent-core'
import { createImageSkill } from '../src/renderer/src/ai-skill'
import { buildSkillQuestion, candidateSkills } from '@easyoffice/local-models'

describe('Image prompt budget and decision candidate', () => {
  it('keeps the composed system prompt within 3,000 characters with the longest language suffix', () => {
    const skill = createImageSkill({ describeDocument: () => '', decisionEnabled: () => true } as never)
    const total = runtimePreamble().length + skill.systemPrompt.length + 121
    console.log('IMAGE-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('decide(intent=')
    const names = skill.tools.map((t) => t.name)
    for (const name of ['photo_info', 'photo_adjust', 'photo_export', 'list_commands', 'run_command', 'photo_layers', 'photo_crop', 'photo_resize']) {
      expect(names).toContain(name)
    }
    expect(names).not.toContain('decide')
  })

  it('adds the decide line only while local decision is enabled and keeps the tool schema compact', () => {
    const on = createImageSkill({ describeDocument: () => '', decisionEnabled: () => true } as never)
    const off = createImageSkill({ describeDocument: () => '', decisionEnabled: () => false } as never)
    expect(on.systemPrompt).toContain('decide(intent=')
    expect(off.systemPrompt).not.toContain('decide(intent=')
    expect(off.systemPrompt.length).toBeLessThanOrEqual(2100)
    expect(runtimePreamble().length + on.systemPrompt.length + 121).toBeLessThanOrEqual(3000)
    const tools = off.tools.reduce(
      (n, tool) => n + JSON.stringify({ d: tool.description, s: tool.inputSchema }).length,
      0,
    )
    expect(tools).toBeLessThanOrEqual(5500)
  })

  it('keeps the decision question tiny and app-scoped', () => {
    const skills = candidateSkills('image', { hasImage: true })
    expect(skills.map((s) => s.id)).toEqual(['image.rotate-enhance'])
    const text = JSON.stringify(buildSkillQuestion(skills))
    console.log('IMAGE-DECISION-QUESTION-CHARS', text.length)
    expect(text.length).toBeLessThanOrEqual(1200)
    expect(text).not.toContain('photo_adjust')
  })
})