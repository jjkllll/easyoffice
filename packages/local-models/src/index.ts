export type {
  FitVerdict,
  GpuInfo,
  MachineProfile,
  ModelAssessment,
  ModelKind,
  ModelSpec,
  Recommendation,
  RecommendationReason,
  SpeedClass,
} from './types'
export {
  parseLinuxVram,
  parseMacDisplays,
  parseNvidiaSmi,
  parseWindowsVideoControllers,
  probeMachine,
} from './hardware'
export type { ProbeDeps } from './hardware'
export {
  FAST_TOK_PER_SEC,
  MIN_USABLE_TOK_PER_SEC,
  USABLE_TOK_PER_SEC,
  assessModel,
  budgetFor,
  estimateKvGB,
  estimateTokPerSec,
  recommend,
  speedClassOf,
} from './recommend'
export type { Budget } from './recommend'
export { LLM_CATALOG } from './catalog'
