import type { ModelSpec } from './types'
import { assessModel, budgetFor, speedClassOf } from './recommend'

/**
 * Decision models are a separate catalogue because they are chosen for a
 * different job: low latency and reliable structured output, not world
 * knowledge. It ships EMPTY on purpose — a row needs a verified repository, GGUF
 * file name, license and sha256, and inventing one would produce a download
 * that 404s. Imported GGUF files and the language catalogue can still be used
 * as the decision model from the settings page.
 */
export const DECISION_CATALOG: readonly ModelSpec[] = [
  {
    // https://hf-mirror.com/ggml-org/Kev-4B-GGUF (also on ModelScope, same bytes)
    // A TypeSafe "System One" decision model: it does NOT chat, it answers typed
    // questions with probabilities over POST /v1/systemone. The runtime we ship
    // (llama.cpp b13171) includes that API (PR #29818), so the weights are usable
    // as-is — through the decision protocol, not through chat completions.
    id: 'kev-4b-q4km',
    kind: 'llm',
    role: 'decision',
    api: 'systemone',
    label: 'Kev-4B（决策，Q4_K_M）',
    paramsB: 4,
    quantization: 'Q4_K_M',
    weightGB: 2.83,
    contextTokens: 8_192,
    toolCalling: false,
    structuredOutput: true,
    license: 'Apache-2.0',
    installable: true,
    note: 'TypeSafe decision model: answers typed questions with probabilities via /v1/systemone (no chat).',
    digests: {
      'Kev-4B-Q4_K_M.gguf': '33ae6b18926502b2209a1bf7d3b61a350d65938441515c686bb87d226a19eff9',
    },
    sources: {
      huggingface: { repo: 'ggml-org/Kev-4B-GGUF', files: ['Kev-4B-Q4_K_M.gguf'] },
      modelscope: { repo: 'ggml-org/Kev-4B-GGUF', files: ['Kev-4B-Q4_K_M.gguf'] },
    },
  },
]

/** Only a System One model can answer the decision protocol; chat models cannot. */
export function isDecisionModel(modelId: string): boolean {
  return DECISION_CATALOG.some((spec) => spec.id === modelId && spec.api === 'systemone')
}

export interface DecisionPick {
  spec: ModelSpec
  /** estimated decode speed, tokens/s */
  tokPerSec: number
  /** per-turn latency band the UI shows */
  latency: 'instant' | 'quick' | 'slow'
  why: string
}

/**
 * Rank candidates for decision work: tool calling first (hard gate), then the
 * smallest model that still answers fast enough. A 0.8B that answers in 200ms
 * beats a 14B that reasons better and takes 4s, because a decision blocks the
 * turn it belongs to.
 */
export function recommendDecision(
  machine: Parameters<typeof budgetFor>[0],
  candidates: readonly ModelSpec[],
): DecisionPick[] {
  const budget = budgetFor(machine)
  const picks: DecisionPick[] = []
  for (const spec of candidates) {
    if (!spec.toolCalling) continue
    const assessment = assessModel(spec, machine, budget)
    if (assessment.verdict === 'too-big') continue
    const speed = speedClassOf(assessment.estimatedTokPerSec)
    if (speed === 'unusable') continue
    picks.push({
      spec,
      tokPerSec: assessment.estimatedTokPerSec,
      latency:
        assessment.estimatedTokPerSec >= 60
          ? 'instant'
          : assessment.estimatedTokPerSec >= 15
            ? 'quick'
            : 'slow',
      why: `${assessment.estimatedTokPerSec} tok/s · 需 ${assessment.budgetGB} GB`,
    })
  }
  // fastest first for a given size class, smallest weights first on ties
  return picks.sort((a, b) => b.tokPerSec - a.tokPerSec || a.spec.weightGB - b.spec.weightGB)
}
