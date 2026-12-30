import { describe, expect, it } from 'vitest'
import { buildPromptPlanQuestions, readPromptPlan } from '../src'

describe('prompt plan questions', () => {
  it('asks one bounded mode and two yes/no questions', () => {
    const questions = buildPromptPlanQuestions()
    expect(Object.keys(questions).sort()).toEqual(['mode', 'needAppPrompt', 'needContext'])
    expect(questions.mode?.type).toBe('choice')
    expect(questions.needAppPrompt?.type).toBe('noul')
    expect(questions.needContext?.type).toBe('noul')
  })
})

describe('readPromptPlan', () => {
  it('drops app rules and context for an unambiguous chat', () => {
    expect(
      readPromptPlan({
        mode: { choice: 'chat', confidence: 0.9 },
        needAppPrompt: { noul: 0.9 },
        needContext: { noul: 0.9 },
      }),
    ).toEqual({ mode: 'chat', includeAppPrompt: false, includeContext: false, confidence: 0.9 })
  })

  it('keeps general questions light and document questions full', () => {
    expect(
      readPromptPlan({
        mode: { choice: 'ask', confidence: 0.8 },
        needAppPrompt: { noul: 0.2 },
        needContext: { noul: 0.1 },
      }),
    ).toMatchObject({ mode: 'ask', includeAppPrompt: false, includeContext: false })
    expect(
      readPromptPlan({
        mode: { choice: 'ask', confidence: 0.8 },
        needAppPrompt: { noul: 0.3 },
        needContext: { noul: 0.9 },
      }),
    ).toMatchObject({ mode: 'ask', includeAppPrompt: true, includeContext: true })
  })

  it('keeps app rules and context for analyze/edit', () => {
    expect(
      readPromptPlan({ mode: { choice: 'edit', confidence: 0.8 }, needContext: { noul: 0.1 } }),
    ).toMatchObject({ mode: 'edit', includeAppPrompt: true, includeContext: true })
    expect(
      readPromptPlan({ mode: { choice: 'analyze', confidence: 0.7 }, needContext: { noul: 0 } }),
    ).toMatchObject({ mode: 'analyze', includeAppPrompt: true, includeContext: true })
  })

  it('falls back to the highest probability when choice is absent', () => {
    expect(readPromptPlan({ mode: { probabilities: { chat: 0.7, action: 0.3 } } })).toMatchObject({
      mode: 'chat',
      confidence: 0.7,
    })
  })

  it('returns null for missing or unknown modes', () => {
    expect(readPromptPlan({})).toBeNull()
    expect(readPromptPlan({ mode: { choice: 'unknown', confidence: 1 } })).toBeNull()
  })
})
