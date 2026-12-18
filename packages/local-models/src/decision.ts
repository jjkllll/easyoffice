import type { ModelSpec } from './types'
import { assessModel, budgetFor, speedClassOf } from './recommend'

/**
 * Decision models are a separate catalogue because they are chosen for a
 * different job: low latency and reliable structured output, not world
 * knowledge. Both rows are the same System One model at two sizes: 0.8B for
 * machines that must keep it resident, 4B when there is room to think. A row
 * needs a verified repository, GGUF file name, license and sha256 — inventing
 * one would produce a download that 404s. Imported GGUF files and the language
 * catalogue can still be used as the decision model from the settings page.
 */
export const DECISION_CATALOG: readonly ModelSpec[] = [
  {
    // https://hf-mirror.com/ggml-org/Kev-0.8B-GGUF (also on ModelScope, same bytes)
    // The lighter cut of the same decision model. Upstream publishes only BF16
    // and Q8_0, so this is the smallest artifact that exists — 0.76 GB against
    // the 4B's 2.83 GB, for machines with no GPU and little RAM.
    id: 'kev-0.8b-q8',
    kind: 'llm',
    role: 'decision',
    api: 'systemone',
    label: 'Kev-0.8B（决策，Q8_0）',
    paramsB: 0.8,
    quantization: 'Q8_0',
    weightGB: 0.76,
    contextTokens: 8_192,
    toolCalling: false,
    structuredOutput: true,
    license: 'Apache-2.0',
    installable: true,
    note: 'Light decision model: 0.76 GB of weights, resident on CPU-only machines; same /v1/systemone protocol as Kev-4B.',
    digests: {
      'Kev-0.8B-Q8_0.gguf': '27278f34eb3273bceea4c053dc50dd61a5161da21a718c4aacdf8fd5830771d0',
    },
    sources: {
      huggingface: { repo: 'ggml-org/Kev-0.8B-GGUF', files: ['Kev-0.8B-Q8_0.gguf'] },
      modelscope: { repo: 'ggml-org/Kev-0.8B-GGUF', files: ['Kev-0.8B-Q8_0.gguf'] },
    },
  },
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
