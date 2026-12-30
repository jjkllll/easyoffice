import {
  SYSTEMONE_LIMITS,
  buildPromptPlanQuestions,
  buildSkillQuestion,
  buildSystemOneRequest,
  candidateSkills,
  decisionState,
  readPromptPlan,
  readSkillDecision,
  systemOneBytes,
  type PromptPlan,
  type SkillApp,
  type SkillDecision,
  type SkillSpec,
  type SystemOneQuestion,
  type SystemOneRequest,
} from '@easyoffice/local-models'
import { readSettings, syncLocalRoleEndpoint } from './endpoint'
import { installedModels } from './download'
import { isDecisionCapableModel } from './import'
import { runningInfo, slotKey, startRuntime } from './runtime'

/**
 * The pre-router (path A): one typed question to the local decision model, no
 * LLM involved. It either names a skill with enough confidence, asks the user
 * between two or three options, or gives up so the caller can take the old
 * (LLM) route.
 *
 * Two rules matter more than anything here:
 *  - never execute on a low-confidence answer (asking is cheaper than undoing);
 *  - never let a health check make the UI wait (30 s cache, 3 s request cap).
 */

const HEALTH_TTL_MS = 30_000
/** failures are rechecked sooner so a starting model becomes usable without a restart */
const HEALTH_FAIL_TTL_MS = 1_000
/** the availability gate must never make the UI wait on a cold start */
const READY_TIMEOUT_MS = 1_000
/** a real 4B decision turn can take tens of seconds on CPU; wait long enough to use it */
const ROUTE_TIMEOUT_MS = 30_000
/** The model's option limit is unknown; stay well inside it. */
const MAX_OPTIONS = 10
const AUTO_CONFIDENCE = 0.6
const ASK_CONFIDENCE = 0.35
const LOG_SIZE = 20

export type RouteOutcome = 'skill' | 'ask' | 'fallback'

export interface RouteResult {
  outcome: RouteOutcome
  /** reason codes the UI localizes */
  reason:
    | 'ok'
    | 'disabled'
    | 'no-model'
    | 'no-candidates'
    | 'too-many'
    | 'too-long'
    | 'timeout'
    | 'low-confidence'
    | 'none'
    | 'unreachable'
  skill: SkillSpec | null
  confidence: number
  alternatives: Array<{ id: string; label: string; probability: number }>
  latencyMs: number
  /** structured prompt plan answered by the same decision-model call */
  plan?: PromptPlan | null
}

export interface RouteRequest {
  app: SkillApp
  intent: string
  context?: {
    hasSelection?: boolean
    hasDocument?: boolean
    hasWorkbook?: boolean
    hasPdf?: boolean
    hasImage?: boolean
  }
  /** record without executing (the LLM still does the work) */
  shadow?: boolean
  /** also ask the prompt-plan questions (opt-in per interface) */
  plan?: boolean
  /** aborts an in-flight fetch when the renderer times out or is cancelled */
  signal?: AbortSignal
}

interface RouteLogEntry extends RouteResult {
  at: string
  app: SkillApp
  intent: string
  /** true when the LLM did the work and this was only recorded */
  shadow: boolean
}

const log: RouteLogEntry[] = []

export function recentRoutes(): readonly RouteLogEntry[] {
  return log
}

let health: { at: number; ok: boolean } | null = null

function decisionSettings(): { enabled: boolean; modelId: string; context: number } {
  const settings = readSettings()
  const decision = settings.localLlm?.decision
  return {
    enabled: decision?.enabled === true,
    modelId: decision?.modelId ?? '',
    context: decision?.context ?? 8_192,
  }
}

/** Warm the decision slot when the user enabled it but nothing is running. */
async function ensureDecisionRuntime(modelId: string, context: number): Promise<boolean> {
  if (runningInfo('decision')) return true
  if (!isDecisionCapableModel(modelId) || !installedModels().includes(modelId)) return false
  try {
    const started = await startRuntime({
      modelId,
      role: 'decision',
      context,
      threads: 0,
      gpuLayers: 'auto',
      autoStarted: true,
    })
    syncLocalRoleEndpoint(
      {
        baseUrl: started.baseUrl,
        apiKey: started.apiKey,
        model: modelId,
        contextWindow: started.context,
      },
      'decision',
    )
    return true
  } catch {
    return false
  }
}

/**
 * Cached "can the decision path be used right now?".
 *
 * Availability is checked before every request: enabled + model chosen +
 * runtime up + /v1/systemone answering. A cold start is kicked off in the
 * background but never awaited by the gate; until it is answerable the caller
 * goes straight to the existing LLM path.
 */
export async function decisionReady(): Promise<boolean> {
  const { enabled, modelId, context } = decisionSettings()
  if (!enabled || !modelId || !isDecisionCapableModel(modelId)) {
    health = null
    return false
  }
  if (health) {
    const ttl = health.ok ? HEALTH_TTL_MS : HEALTH_FAIL_TTL_MS
    if (Date.now() - health.at < ttl) return health.ok
  }
  const info = runningInfo('decision')
  if (!info) {
    health = { at: Date.now(), ok: false }
    // warm the slot without blocking this request
    void ensureDecisionRuntime(modelId, context).catch(() => false)
    return false
  }
  // A lightweight endpoint check: /v1/systemone runs a real model forward and
  // takes seconds on CPU, so it must not sit in front of every request.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), READY_TIMEOUT_MS)
  let ok: boolean
  try {
    const response = await fetch(`${info.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${slotKey('decision')}` },
      signal: controller.signal,
    })
    ok = response.ok
    if (ok) {
      // llama.cpp reports the model's output modalities here; a chat model is
      // not a decision model even though the process is listening.
      try {
        const body = (await response.json()) as {
          data?: Array<{ id?: string; architecture?: { output_modalities?: unknown } }>
        }
        const entries = Array.isArray(body.data) ? body.data : []
        const entry = entries.find((item) => item.id === modelId) ?? entries[0]
        const output = entry?.architecture?.output_modalities
        if (Array.isArray(output) && !output.includes('decisions')) ok = false
      } catch {
        // an older server without architecture metadata falls back to the catalogue check
      }
    }
  } catch {
    ok = false
  } finally {
    clearTimeout(timer)
  }
  health = { at: Date.now(), ok }
  return ok
}

function remember(entry: RouteLogEntry): void {
  log.unshift(entry)
  if (log.length > LOG_SIZE) log.pop()
}

function finish(request: RouteRequest, result: RouteResult): RouteResult {
  remember({
    ...result,
    at: new Date().toISOString(),
    app: request.app,
    intent: request.intent,
    shadow: request.shadow === true,
  })
  return result
}

const empty = (
  reason: RouteResult['reason'],
  latencyMs = 0,
  plan: PromptPlan | null = null,
): RouteResult => ({
  outcome: 'fallback',
  reason,
  skill: null,
  confidence: 0,
  alternatives: [],
  latencyMs,
  plan,
})

/**
 * Ask the decision model which skill this request wants. A 'fallback' outcome is
 * a normal answer, not an error: the caller then uses the existing LLM route.
 */
export async function routeSkill(request: RouteRequest): Promise<RouteResult> {
  const startedAt = Date.now()
  const { enabled } = decisionSettings()
  if (!enabled) return finish(request, empty('disabled'))
  if (!(await decisionReady())) return finish(request, empty('no-model', Date.now() - startedAt))
  const state = decisionState(request.intent)
  if (!state) return finish(request, empty('too-long', Date.now() - startedAt))

  const skills = candidateSkills(request.app, request.context ?? {})
  const includePlan = request.plan === true
  const canRouteSkill = skills.length > 0 && skills.length <= MAX_OPTIONS
  const skillReason = skills.length === 0 ? 'no-candidates' : 'too-many'
  if (!includePlan && !canRouteSkill) {
    return finish(request, empty(skillReason, Date.now() - startedAt))
  }

  const info = runningInfo('decision')
  if (!info) return finish(request, empty('no-model', Date.now() - startedAt))

  const questions: Record<string, SystemOneQuestion> = includePlan ? buildPromptPlanQuestions() : {}
  if (canRouteSkill) questions.skill = buildSkillQuestion(skills)
  let requestBody: SystemOneRequest
  try {
    requestBody = buildSystemOneRequest(state, questions)
  } catch {
    // a malformed question set is a caller bug, not something to ask a model
    return finish(request, empty('too-long', Date.now() - startedAt))
  }
  // budget: the routing request measured 3.5 KB worst case; past the ceiling
  // the turn goes to the LLM rather than sending a prompt nobody sized
  if (systemOneBytes(requestBody) > SYSTEMONE_LIMITS.routingBytes) {
    return finish(request, empty('too-long', Date.now() - startedAt))
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS)
  const onCancel = (): void => controller.abort()
  if (request.signal?.aborted) controller.abort()
  else request.signal?.addEventListener('abort', onCancel, { once: true })
  try {
    const response = await fetch(`${info.baseUrl}/systemone`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${slotKey('decision')}`,
      },
      // one wire builder for every caller: a score question is sent as its
      // `criteria` array, never as the local `levels` field
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    })
    if (!response.ok) {
      return finish(request, empty('unreachable', Date.now() - startedAt))
    }
    const body = (await response.json()) as {
      answers?: Record<
        string,
        {
          choice?: string
          probabilities?: Record<string, number>
          confidence?: number
          noul?: number
        }
      >
    }
    const latencyMs = Date.now() - startedAt
    // The prompt plan is answered in the same forward pass as the skill
    // question, so chat/general turns still get a plan even without a skill.
    const plan = includePlan ? readPromptPlan(body.answers) : null
    if (!canRouteSkill) {
      return finish(request, {
        ...empty(skillReason, latencyMs),
        plan,
      })
    }
    const decision: SkillDecision = readSkillDecision(body.answers?.skill, skills)
    const alternatives = decision.alternatives.slice(0, 3).map((entry) => ({
      id: entry.id,
      label: skills.find((skill) => skill.id === entry.id)?.label ?? entry.id,
      probability: entry.probability,
    }))
    if (!decision.skill) {
      return finish(request, { ...empty('none', latencyMs), alternatives, plan })
    }
    if (decision.confidence >= AUTO_CONFIDENCE) {
      return finish(request, {
        outcome: 'skill',
        reason: 'ok',
        skill: decision.skill,
        confidence: decision.confidence,
        alternatives,
        latencyMs,
        plan,
      })
    }
    if (decision.confidence >= ASK_CONFIDENCE) {
      return finish(request, {
        outcome: 'ask',
        reason: 'low-confidence',
        skill: decision.skill,
        confidence: decision.confidence,
        alternatives,
        latencyMs,
        plan,
      })
    }
    return finish(request, {
      outcome: 'fallback',
      reason: 'low-confidence',
      skill: null,
      confidence: decision.confidence,
      alternatives,
      latencyMs,
      plan,
    })
  } catch (error) {
    const aborted = controller.signal.aborted
    return finish(request, empty(aborted ? 'timeout' : 'unreachable', Date.now() - startedAt))
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onCancel)
  }
}
