import type { MacroBudget } from './types'

/** Default model round-trips one macro run may spend. */
export const DEFAULT_MODEL_CALLS = 30
/** Default wall-clock budget for one macro run. */
export const DEFAULT_WALLCLOCK_MS = 10 * 60_000

export interface BudgetState {
  readonly modelCallLimit: number
  readonly wallclockLimitMs: number
  readonly startedAt: number
  modelCalls: number
  /** true when the call fits and is counted; false when the budget is spent */
  recordModelCall(): boolean
  wallclockExceeded(): boolean
  elapsedMs(): number
}

export function createBudget(limits: MacroBudget = {}): BudgetState {
  const state: BudgetState = {
    modelCallLimit: limits.modelCalls ?? DEFAULT_MODEL_CALLS,
    wallclockLimitMs: limits.wallclockMs ?? DEFAULT_WALLCLOCK_MS,
    startedAt: Date.now(),
    modelCalls: 0,
    recordModelCall() {
      if (state.modelCalls >= state.modelCallLimit) return false
      state.modelCalls += 1
      return true
    },
    wallclockExceeded() {
      return state.elapsedMs() > state.wallclockLimitMs
    },
    elapsedMs() {
      return Date.now() - state.startedAt
    },
  }
  return state
}
