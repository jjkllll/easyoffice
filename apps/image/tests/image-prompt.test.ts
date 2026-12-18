import { describe, expect, it } from 'vitest'
import { runtimePreamble } from '@easyoffice/agent-core'
import { createImageSkill } from '../src/renderer/src/ai-skill'
import { buildSkillQuestion, candidateSkills } from '../../../packages/local-models/src/skills'

describe('Image prompt budget and decision candidate', () => {
  it('keeps the composed system prompt within 3,000 characters', () => {
    const skill = createImageSkill({ describeDocument: () => '' } as never)
    const total = runtimePreamble().length + skill.systemPrompt.length
    console.log('IMAGE-SYSTEM-CHARS', total, 'base', skill.systemPrompt.length)
    expect(total).toBeLessThanOrEqual(3000)
    expect(skill.systemPrompt).toContain('decide(intent=')
    const names = skill.tools.map((t) => t.name)
    for (const name of ['photo_info', 'photo_adjust', 'photo_export', 'list_commands', 'run_command', 'photo_layers', 'photo_crop', 'photo_resize']) {
      expect(names).toContain(name)
    }
    expect(names).not.toContain('decide')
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