import { describe, expect, it } from 'vitest'
import { SKILL_PACKS, overallBudget, promptBudget, toolTokens } from '../src'

describe('toolTokens', () => {
  it('approximates four characters per token', () => {
    expect(toolTokens('abc')).toBe(1)
    expect(toolTokens('a'.repeat(400))).toBe(100)
  })
})

describe('promptBudget', () => {
  it('counts the whole catalogue against one skill', () => {
    const budget = promptBudget(SKILL_PACKS)
    expect(budget.skillCount).toBe(SKILL_PACKS.length)
    expect(budget.fullCatalogTokens).toBeGreaterThan(budget.skillScopedTokens)
    expect(budget.savedRatio).toBeGreaterThan(0.5)
  })

  it('handles an empty list without dividing by zero', () => {
    expect(promptBudget([])).toMatchObject({ fullCatalogTokens: 0, savedRatio: 0 })
  })

  it('overallBudget covers every app', () => {
    expect(overallBudget().skillCount).toBe(SKILL_PACKS.length)
  })
})
