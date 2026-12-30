/**
 * Per-run prompt plan. The decision model answers a bounded set of questions
 * (mode + whether the app rules and live context are needed); the loop maps
 * that plan onto the system prompt, tool list and attached context. It never
 * takes prompt text from the model.
 */
import type { PreRouteExecution } from './types'

export type PromptPlanMode = 'chat' | 'ask' | 'analyze' | 'edit' | 'action'

export interface PromptPlan {
  mode: PromptPlanMode
  /** include the application/skill operating rules in the system prompt */
  includeAppPrompt: boolean
  /** attach the live interface context (document outline, selection, ...) to the user turn */
  includeContext: boolean
  /** confidence of the mode answer (0..1) */
  confidence: number
}

/** Below this confidence the loop keeps the full pre-existing prompt/context. */
export const PROMPT_PLAN_MIN_CONFIDENCE = 0.5

const MODES: readonly PromptPlanMode[] = ['chat', 'ask', 'analyze', 'edit', 'action']

/** Validate and clamp a plan that arrived over the renderer bridge. */
export function normalizePromptPlan(raw: unknown): PromptPlan | null {
  if (!raw || typeof raw !== 'object') return null
  const entry = raw as Record<string, unknown>
  if (typeof entry.mode !== 'string' || !MODES.includes(entry.mode as PromptPlanMode)) return null
  const mode = entry.mode as PromptPlanMode
  const confidence =
    typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
      ? Math.min(1, Math.max(0, entry.confidence))
      : 0
  // An uncertain answer must not strip the app rules or context: keep the old
  // full prompt path rather than guess.
  if (confidence < PROMPT_PLAN_MIN_CONFIDENCE) return null
  if (mode === 'chat') {
    return { mode, includeAppPrompt: false, includeContext: false, confidence }
  }
  if (mode === 'ask') {
    const aboutContent = entry.includeContext === true
    return {
      mode,
      includeAppPrompt: entry.includeAppPrompt === true || aboutContent,
      includeContext: aboutContent,
      confidence,
    }
  }
  if (mode === 'analyze' || mode === 'edit') {
    return { mode, includeAppPrompt: true, includeContext: true, confidence }
  }
  return {
    mode,
    includeAppPrompt: true,
    includeContext: entry.includeContext !== false,
    confidence,
  }
}

/** Result of one decision-model assessment: a prompt plan and/or an executed skill. */
export interface PreRouteAssessment {
  plan: PromptPlan | null
  execution: PreRouteExecution | null
}
