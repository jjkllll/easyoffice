/**
 * Renderer-side pre-route: ask the local decision model before the main LLM.
 *
 * The decision model is only consulted when the bridge reports it ready; any
 * failure or a non-skill answer returns null and the caller keeps the existing
 * LLM path. No prompt text lives here — only the structural order of the two
 * paths (availability gate → route → execute | LLM).
 */

import { normalizePromptPlan, type PreRouteAssessment, type PromptPlan } from './prompt-plan'
import type { PreRouteExecution } from './types'

export interface DecisionRouteResult {
  outcome: 'skill' | 'ask' | 'fallback'
  reason: string
  skill: { id: string; label: string } | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
  /** structured prompt plan answered by the same decision-model call */
  plan?: PromptPlan | null
  /** optional LLM quick-route parameters, validated by the app executor before use */
  params?: Record<string, unknown>
}

export interface DecisionBridge {
  decisionReady?(): Promise<boolean>
  route?(input: {
    app: string
    intent: string
    context?: Record<string, boolean>
    shadow?: boolean
    /** ask the prompt-plan questions alongside the skill question */
    plan?: boolean
    /** identifies this request so a timed-out renderer can cancel the main-process fetch */
    requestId?: string
  }): Promise<DecisionRouteResult>
  /** abort an in-flight route in the main process (best effort) */
  cancelRoute?(requestId: string): void
}

/** An automatic pre-route waits this long for the local decision model, then hands the turn to the main LLM. */
export const DECISION_ROUTE_TIMEOUT_MS = 1_000
/** After a timeout the local route is skipped for this long so slow hardware does not add the wait to every turn. */
export const DECISION_ROUTE_COOLDOWN_MS = 60_000

let routeCooldownUntil = 0
let shadowInFlight = false

/** Test hook: forget a timeout cooldown (also useful after the user changes the decision model). */
export function resetDecisionRouteState(): void {
  routeCooldownUntil = 0
  shadowInFlight = false
}

export function decisionBridge(): DecisionBridge | undefined {
  return (globalThis as { localModels?: DecisionBridge }).localModels
}

export interface DecisionSkillExecution {
  output: string
  summary?: string
  isError?: boolean
  mutated?: boolean
  /** deterministic simple command handled silently */
  silent?: boolean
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
async function routeThroughGate(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  /** record the route without letting it execute or replace the LLM path */
  shadow?: boolean
  /** ask the prompt-plan questions alongside the skill question */
  plan?: boolean
  /** how long to wait for ready + route before falling back */
  timeoutMs?: number
  /** optional bridge, for embedders/tests that cannot set globalThis.localModels */
  bridge?: DecisionBridge
}): Promise<DecisionRouteResult | null> {
  const bridge = input.bridge ?? decisionBridge()
  if (!bridge?.decisionReady || !bridge.route) return null
  const requestId = typeof bridge.cancelRoute === 'function' ? newRequestId() : undefined
  const routeInput = {
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
    ...(input.plan ? { plan: true } : {}),
    ...(requestId ? { requestId } : {}),
  }
  if (input.shadow) {
    // Shadow mode only records the route; it never blocks or executes.
    if (shadowInFlight || Date.now() < routeCooldownUntil) return null
    shadowInFlight = true
    void (async () => {
      try {
        if (await bridge.decisionReady!()) await bridge.route!({ ...routeInput, shadow: true })
      } catch {
        /* diagnostics only */
      } finally {
        shadowInFlight = false
      }
    })()
    return null
  }
  if (Date.now() < routeCooldownUntil) return null
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const routed = await Promise.race([
    (async () => {
      if (!(await bridge.decisionReady!())) return null
      return bridge.route!(routeInput)
    })().catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve(null)
      }, input.timeoutMs ?? DECISION_ROUTE_TIMEOUT_MS)
    }),
  ])
  if (timer !== undefined) clearTimeout(timer)
  if (timedOut) {
    if (requestId) bridge.cancelRoute?.(requestId)
    routeCooldownUntil = Date.now() + DECISION_ROUTE_COOLDOWN_MS
    return null
  }
  return routed
}

export async function preRouteDecision(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  shadow?: boolean
  timeoutMs?: number
  bridge?: DecisionBridge
}): Promise<DecisionRouteResult | null> {
  const routed = await routeThroughGate(input)
  if (!routed || routed.outcome !== 'skill' || !routed.skill) return null
  return routed
}

/**
 * Ask only for the prompt plan (no skill execution), for interfaces that do
 * not route skills through the decision model (e.g. the home assistant).
 * Returns null when the model is disabled/unready/timed out, so the caller
 * keeps its full prompt.
 */
export async function preRoutePlan(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  shadow?: boolean
  timeoutMs?: number
  bridge?: DecisionBridge
}): Promise<PromptPlan | null> {
  const routed = await routeThroughGate({ ...input, plan: true })
  return normalizePromptPlan(routed?.plan)
}

/**
 * Single decision-model call for both prompt planning and skill pre-routing.
 * Returns the executed skill (with the plan attached) when one was handled, or
 * the assessment carrying only the plan, or null when no plan/execution is
 * available (caller keeps the full existing prompt path).
 */
export async function preRouteAssess(input: {
  app: string
  intent: string
  context?: Record<string, boolean>
  tool?: DecisionSkillTool | null
  shadow?: boolean
  timeoutMs?: number
  bridge?: DecisionBridge
  /** called only after the route succeeds, right before execution */
  captureSnapshot?: () => unknown
  /** false keeps only the prompt plan: the skill must not execute (compound turn) */
  canExecuteSkill?: (routed: DecisionRouteResult) => boolean
}): Promise<PreRouteExecution | PreRouteAssessment | null> {
  const routed = await routeThroughGate({
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
    ...(input.shadow ? { shadow: true } : {}),
    plan: true,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.bridge ? { bridge: input.bridge } : {}),
  })
  const plan = normalizePromptPlan(routed?.plan)
  if (!routed) return null
  if (
    routed.outcome !== 'skill' ||
    !routed.skill ||
    !input.tool?.executeIntent ||
    (input.canExecuteSkill && !input.canExecuteSkill(routed))
  ) {
    return plan ? { plan, execution: null } : null
  }
  try {
    const snapshot = input.captureSnapshot?.()
    const execution = await input.tool.executeIntent(input.intent, routed)
    if (!execution.handled) return plan ? { plan, execution: null } : null
    return {
      output: execution.output,
      ...(execution.summary ? { summary: execution.summary } : {}),
      ...(execution.isError ? { isError: true } : {}),
      ...(execution.mutated ? { mutated: true } : {}),
      ...(execution.silent ? { silent: true } : {}),
      ...(execution.mutated && snapshot !== undefined ? { snapshotBefore: snapshot } : {}),
      ...(plan ? { plan } : {}),
    }
  } catch {
    return plan ? { plan, execution: null } : null
  }
}

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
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
  shadow?: boolean
  timeoutMs?: number
  bridge?: DecisionBridge
  /** called only after the route succeeds, right before execution */
  captureSnapshot?: () => unknown
}): Promise<PreRouteExecution | null> {
  if (!input.tool?.executeIntent) return null
  const routed = await preRouteDecision({
    app: input.app,
    intent: input.intent,
    ...(input.context ? { context: input.context } : {}),
    ...(input.shadow ? { shadow: true } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.bridge ? { bridge: input.bridge } : {}),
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
      ...(execution.silent ? { silent: true } : {}),
      ...(execution.mutated && snapshot !== undefined ? { snapshotBefore: snapshot } : {}),
    }
  } catch {
    return null
  }
}
