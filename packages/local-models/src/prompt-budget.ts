import { SKILL_PACKS, type SkillSpec } from './skills'

/**
 * What the prompt actually costs. Two numbers the settings page can show next to
 * the decision router: the catalogue the LLM had to carry before, and what one
 * skill-scoped prompt costs instead.
 *
 * Characters are converted with the usual 4-chars-per-token approximation — it
 * is a planning figure, not a tokenizer, and it is labelled as such in the UI.
 */

const CHARS_PER_TOKEN = 4

/** Tokens one tool definition costs in an agent prompt (name + schema + docs). */
export function toolTokens(description: string): number {
  return Math.round(description.length / CHARS_PER_TOKEN)
}

export interface PromptBudget {
  /** every skill as a tool definition would cost this much, every request */
  fullCatalogTokens: number
  /** one routed skill described to a human / to the narrow channel */
  skillScopedTokens: number
  skillCount: number
  /** how much smaller the routed prompt is, as a ratio (0..1 saved) */
  savedRatio: number
}

/** Budget for one app: the whole accepted vocabulary vs a single skill. */
export function promptBudget(skills: readonly SkillSpec[]): PromptBudget {
  const fullCatalogTokens = skills.reduce(
    (sum, skill) => sum + toolTokens(`${skill.label} ${skill.when} ${skill.id}`),
    0,
  )
  const widest = skills.reduce(
    (max, skill) => Math.max(max, toolTokens(`${skill.label} ${skill.when}`)),
    0,
  )
  return {
    fullCatalogTokens,
    skillScopedTokens: widest,
    skillCount: skills.length,
    savedRatio:
      fullCatalogTokens > 0 ? Math.round((1 - widest / fullCatalogTokens) * 100) / 100 : 0,
  }
}

/** Budget across every app, for the settings page's summary line. */
export function overallBudget(): PromptBudget {
  return promptBudget(SKILL_PACKS)
}
