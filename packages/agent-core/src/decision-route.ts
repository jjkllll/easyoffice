/**
 * Renderer-side pre-route: ask the local decision model before the main LLM.
 *
 * The decision model is only consulted when the bridge reports it ready; any
 * failure or a non-skill answer returns null and the caller keeps the existing
 * LLM path. No prompt text lives here — only the structural order of the two
 * paths (availability gate → route → execute | LLM).
 */

export interface DecisionRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
}

export interface DecisionBridge {
  decisionReady?(): Promise<boolean>
  route?(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
  }): Promise<DecisionRouteResult>
}

import type { PreRouteExecution } from './types'

export function decisionBridge(): DecisionBridge | undefined {
  return (globalThis as { localModels?: DecisionBridge }).localModels
}

export interface DecisionSkillExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  handled?: boolean
}

export interface DecisionSkillTool {
  executeIntent?: (intent: string, routed: DecisionRouteResult) => Promise<DecisionSkillExecution>
}

/**
 * Returns the routed skill only when the decision model is ready and answers
 * with a confident skill. Anything else (disabled, starting, low confidence,
 * ask, timeout, transport error) returns null so the caller falls back to LLM.
 */
export async function preRouteDecision(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
}): Promise<DecisionRouteResult | null> {
  const bridge = decisionBridge()
  if (!bridge?.decisionReady || !bridge.route) return null
  try {
    if (!(await bridge.decisionReady())) return null
    const routed = await bridge.route(input)
    if (routed.outcome !== 'skill' || !routed.skill) return null
    return routed
  } catch {
    return null
  }
}

/**
 * Route first, then let the app's own skill executor run the selected skill.
 * Returns null when the decision model cannot answer OR when the skill itself
 * was not wired / needed input — the caller then continues with the LLM path.
 */
export async function preRouteWithDecision(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  tool?: DecisionSkillTool | null
  /** called only after the route succeeds, right before execution */
  captureSnapshot?: () => unknown
}): Promise<PreRouteExecution | null> {
  if (!input.tool?.executeIntent) return null
  const routed = await preRouteDecision({
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
  })
  if (!routed) return null
  try {
    const snapshot = input.captureSnapshot?.()
    const execution = await input.tool.executeIntent(input.intent, routed)
    if (!execution.handled) return null
    return {
      output: execution.output,
      ...(execution.summary ? { summary: execution.summary } : {}),
      ...(execution.isError ? { isError: true } : {}),
      ...(execution.mutated ? { mutated: true } : {}),
      ...(execution.mutated && snapshot !== undefined ? { snapshotBefore: snapshot } : {}),
    }
  } catch {
    return null
  }
}
