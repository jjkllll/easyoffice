/**
 * TypeSafe / System One decision API (llama.cpp `POST /v1/systemone`).
 *
 * A decision model does not chat: it answers typed questions about a state and
 * returns probabilities. That is exactly what "decision" means here, so the app
 * speaks this protocol to models like kev / laya / lev / openjev instead of
 * pretending they are chat models.
 */

export type SystemOneQuestion =
  | {
      type: 'choice'
      instructions: string
      /** option → description (null when the option needs none) */
      criteria: Record<string, string | null>
    }
  | {
      type: 'score'
      instructions: string
      /** 2..10 level descriptions, lowest first */
      levels: string[]
    }
  | { type: 'noul'; instructions: string }

export interface SystemOneRequest {
  state: unknown
  questions: Record<string, SystemOneQuestion>
}

export interface SystemOneAnswer {
  choice?: string
  /** option → probability, sums to 1 */
  probabilities?: Record<string, number>
  /** 0..1, 0 means all options equally likely */
  confidence?: number
  score?: number
  /**
   * score only: level index → its description. llama.cpp sends an object keyed
   * "0".."n" (verified against tools/server/tests/unit/test_systemone.py); an
   * older/hosted server may send the plain ordered array instead.
   */
  legend?: string[] | Record<string, string>
  /** probability that the answer is true (noul) */
  noul?: number
}

export interface SystemOneResponse {
  answers: Record<string, SystemOneAnswer>
  usage?: { input_tokens: number; output_tokens: number }
}

/**
 * The whole budget of a decision request in one place. Every producer — the
 * interface pre-route, the prompt plan and the file-search rerank — is held to
 * these numbers by tests, so a new skill, a longer `when` line or a fatter
 * excerpt cannot grow a prompt nobody measured.
 */
export const SYSTEMONE_LIMITS = {
  /** the user's own words sent as `state`; a longer intent falls back to the LLM */
  stateChars: 512,
  /** one skill candidate's `when` line */
  whenChars: 80,
  /** skill candidates offered to the router (the `none` escape is extra) */
  candidates: 10,
  /** one rerank document's excerpt */
  excerptChars: 1_200,
  /** a routing/plan request: measured worst case 3.5 KB, 4 KB is the ceiling */
  routingBytes: 4_096,
  /** a rerank request: the body cap the decider already enforces */
  rerankBytes: 24 * 1024,
} as const

/** UTF-8 size of one request body, the number every budget check compares. */
export function systemOneBytes(request: unknown): number {
  return new TextEncoder().encode(JSON.stringify(request)).length
}

/**
 * One question, in the shape the server accepts. A `score` question carries its
 * ordered levels as `criteria`; `choice` carries option → description; `noul`
 * carries instructions only. Anything else is a caller bug, not a request the
 * model should be asked to interpret.
 */
function assertQuestion(id: string, question: SystemOneQuestion): void {
  if (!id.trim()) throw new Error('invalid-question')
  if (!question || typeof question !== 'object') throw new Error('invalid-question')
  if (typeof question.instructions !== 'string' || !question.instructions.trim()) {
    throw new Error('invalid-question')
  }
  if (question.type === 'choice') {
    const entries = Object.entries(question.criteria ?? {})
    if (entries.length === 0) throw new Error('invalid-question')
    for (const [option, description] of entries) {
      if (!option.trim()) throw new Error('invalid-question')
      // a descriptive label is optional; a non-string one cannot be sent
      if (description !== undefined && description !== null && typeof description !== 'string') {
        throw new Error('invalid-question')
      }
    }
    return
  }
  if (question.type === 'score') {
    const levels = question.levels
    if (!Array.isArray(levels) || levels.length === 0) throw new Error('invalid-question')
    for (const level of levels) {
      if (typeof level !== 'string' || !level.trim()) throw new Error('invalid-question')
    }
    return
  }
  if (question.type !== 'noul') throw new Error('invalid-question')
}

/** Wire shape: a `score` question sends its levels as `criteria`. */
export function buildSystemOneRequest(
  state: unknown,
  questions: Record<string, SystemOneQuestion>,
): SystemOneRequest {
  const entries = Object.entries(questions ?? {})
  if (entries.length === 0) throw new Error('empty-request')
  const wire: Record<string, unknown> = {}
  for (const [id, question] of entries) {
    assertQuestion(id, question)
    if (question.type === 'score') {
      wire[id] = {
        type: 'score',
        instructions: question.instructions,
        criteria: question.levels,
      }
    } else {
      wire[id] = question
    }
  }
  return { state, questions: wire as SystemOneRequest['questions'] }
}

/** Defensive parse: the server owns the shape, this only refuses obvious junk. */
export function parseSystemOneResponse(raw: unknown): SystemOneResponse {
  if (!raw || typeof raw !== 'object') throw new Error('empty systemone response')
  const answers = (raw as { answers?: unknown }).answers
  if (!answers || typeof answers !== 'object') throw new Error('systemone response has no answers')
  const parsed: Record<string, SystemOneAnswer> = {}
  for (const [id, value] of Object.entries(answers as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    const probabilities =
      entry.probabilities && typeof entry.probabilities === 'object'
        ? Object.fromEntries(
            Object.entries(entry.probabilities as Record<string, unknown>)
              .filter(([, p]) => typeof p === 'number')
              .map(([option, p]) => [option, p as number]),
          )
        : undefined
    const legend = readLegend(entry.legend)
    parsed[id] = {
      ...(typeof entry.choice === 'string' ? { choice: entry.choice } : {}),
      ...(probabilities ? { probabilities } : {}),
      ...(typeof entry.confidence === 'number' ? { confidence: entry.confidence } : {}),
      ...(typeof entry.score === 'number' ? { score: entry.score } : {}),
      ...(legend ? { legend } : {}),
      ...(typeof entry.noul === 'number' ? { noul: entry.noul } : {}),
    }
  }
  const rawUsage = (raw as { usage?: unknown }).usage
  return {
    answers: parsed,
    ...(rawUsage && typeof rawUsage === 'object'
      ? { usage: rawUsage as NonNullable<SystemOneResponse['usage']> }
      : {}),
  }
}

/** The level legend as the server sent it: keyed object or the ordered array. */
function readLegend(raw: unknown): string[] | Record<string, string> | undefined {
  if (Array.isArray(raw)) {
    const levels = raw.filter((l): l is string => typeof l === 'string')
    return levels.length > 0 ? levels : undefined
  }
  if (raw && typeof raw === 'object') {
    const levels = Object.entries(raw as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    )
    return levels.length > 0 ? Object.fromEntries(levels) : undefined
  }
  return undefined
}

/** The smallest request that proves the model answers: one yes/no question. */
export const SYSTEMONE_PROBE: SystemOneRequest = {
  state: 'The user asked: is this local model working?',
  questions: {
    ok: {
      type: 'noul',
      instructions: 'Is the statement positive?',
    },
  },
}
