import { describe, expect, it } from 'vitest'
import {
  DECISION_STATE_MAX_CHARS,
  SKILL_PACKS,
  buildSkillQuestion,
  candidateSkills,
  decisionState,
  readSkillDecision,
} from '../src'

describe('candidateSkills', () => {
  it("returns only the app's own skills", () => {
    const docs = candidateSkills('docs')
    expect(docs.length).toBeGreaterThan(0)
    expect(docs.every((skill) => skill.app === 'docs')).toBe(true)
  })

  it('drops selection-only skills when nothing is selected', () => {
    const withSel = candidateSkills('markdown', { hasSelection: true }).map((s) => s.id)
    const without = candidateSkills('markdown', { hasSelection: false }).map((s) => s.id)
    expect(withSel).toContain('markdown.quote')
    expect(without).not.toContain('markdown.quote')
  })

  it('keeps non-local complex skills out of the quick candidates and caps each app at 10', () => {
    const docs = candidateSkills('docs', { hasSelection: true }).map((s) => s.id)
    expect(docs).not.toContain('docs.batch-pdf')
    expect(docs).not.toContain('docs.polish')
    expect(docs).toContain('docs.apply-style')
    for (const app of ['docs', 'sheets', 'pdf', 'html', 'markdown', 'image', 'slides'] as const) {
      const skills = candidateSkills(app, {
        hasSelection: true,
        hasDocument: true,
        hasWorkbook: true,
        hasPdf: true,
        hasImage: true,
      })
      expect(skills.length, app).toBeLessThanOrEqual(10)
      const text = JSON.stringify(buildSkillQuestion(skills))
      expect(text.length, app).toBeLessThanOrEqual(1200)
    }
  })
})

describe('buildSkillQuestion', () => {
  it('sends label ids with the when line and always offers none', () => {
    const skills = candidateSkills('docs')
    const question = buildSkillQuestion(skills)
    expect(question.type).toBe('choice')
    const criteria = question.type === 'choice' ? question.criteria : {}
    expect(Object.keys(criteria)).toEqual([...skills.map((s) => s.id), 'none'])
    expect(criteria['docs.set-font']).toContain('字体')
  })
})

describe('readSkillDecision', () => {
  const skills = candidateSkills('docs')

  it('reads the chosen skill and orders the alternatives', () => {
    const decision = readSkillDecision(
      {
        choice: 'docs.set-size',
        probabilities: { 'docs.set-size': 0.8, 'docs.set-font': 0.15, none: 0.05 },
        confidence: 0.71,
      },
      skills,
    )
    expect(decision.skill?.id).toBe('docs.set-size')
    expect(decision.confidence).toBeCloseTo(0.71)
    expect(decision.alternatives.map((a) => a.id)).toEqual(['docs.set-size', 'docs.set-font'])
  })

  it('treats none and unknown ids as no skill', () => {
    expect(readSkillDecision({ choice: 'none', confidence: 0.9 }, skills).skill).toBeNull()
    expect(readSkillDecision({ choice: 'docs.ghost', confidence: 0.9 }, skills).skill).toBeNull()
  })
})

describe('skill packs', () => {
  it('declares a capability or an executor for every skill', () => {
    for (const skill of SKILL_PACKS) {
      expect(['ops', 'macro', 'narrate']).toContain(skill.exec)
      expect(skill.when.length).toBeGreaterThan(0)
      expect(skill.when.length).toBeLessThanOrEqual(80)
    }
  })
})

describe('decisionState', () => {
  it('accepts bounded text and rejects empty or over-long requests', () => {
    expect(decisionState('  把选中区域加粗  ')).toBe('把选中区域加粗')
    expect(decisionState('')).toBeNull()
    expect(decisionState('x'.repeat(DECISION_STATE_MAX_CHARS + 1))).toBeNull()
    expect(decisionState('x'.repeat(DECISION_STATE_MAX_CHARS))).toHaveLength(DECISION_STATE_MAX_CHARS)
  })
})
