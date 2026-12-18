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
  legend?: string[]
  /** probability that the answer is true (noul) */
  noul?: number
}

export interface SystemOneResponse {
  answers: Record<string, SystemOneAnswer>
  usage?: { input_tokens: number; output_tokens: number }
}

/** Wire shape: a `score` question sends its levels as `criteria`. */
export function buildSystemOneRequest(
  state: unknown,
  questions: Record<string, SystemOneQuestion>,
): SystemOneRequest {
  const wire: Record<string, unknown> = {}
  for (const [id, question] of Object.entries(questions)) {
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
    parsed[id] = {
      ...(typeof entry.choice === 'string' ? { choice: entry.choice } : {}),
      ...(probabilities ? { probabilities } : {}),
      ...(typeof entry.confidence === 'number' ? { confidence: entry.confidence } : {}),
      ...(typeof entry.score === 'number' ? { score: entry.score } : {}),
      ...(Array.isArray(entry.legend)
        ? { legend: entry.legend.filter((l): l is string => typeof l === 'string') }
        : {}),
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
