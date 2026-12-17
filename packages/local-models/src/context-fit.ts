import type { MachineProfile } from './types'
import { budgetFor, estimateKvGB } from './recommend'

/**
 * Which context window a model should run with.
 *
 * The window is the model's own capability cut down by what the machine can hold:
 * a 32k window on a 4B model needs ~1.5 GB of KV cache on top of the weights, and
 * a 16k window needs half that. Running at the largest step that fits gives the
 * agent room for its prompt (about 6k tokens) without turning the machine into a
 * swap file.
 */

/** Steps a local server is started at, smallest first. */
export const CONTEXT_STEPS: readonly number[] = [8_192, 16_384, 24_576, 32_768]

export interface ContextFitInput {
  /** the model's own trained window */
  contextTokens: number
  weightGB: number
  paramsB: number
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

/**
 * Largest window the budget can hold. The weights and the runtime overhead are
 * paid once; each step is kept only when weights + KV at that step still fit.
 */
export function fitContextWindow(
  spec: ContextFitInput,
  budget: ReturnType<typeof budgetFor>,
): number {
  const ceiling = Math.min(spec.contextTokens, CONTEXT_STEPS[CONTEXT_STEPS.length - 1]!)
  const overhead = 0.8 // GB: the runtime itself, embeddings, compute buffers
  let chosen = CONTEXT_STEPS[0]!
  for (const step of CONTEXT_STEPS) {
    if (step > ceiling) break
    const needs = round(spec.weightGB + estimateKvGB(spec.paramsB, step) + overhead)
    if (needs <= budget.availableGB) chosen = step
  }
  return Math.min(chosen, ceiling)
}

/** The window for one model on this machine. */
export function contextWindowFor(spec: ContextFitInput, machine: MachineProfile): number {
  return fitContextWindow(spec, budgetFor(machine))
}
