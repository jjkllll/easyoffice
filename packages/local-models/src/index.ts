export type {
  DownloadSource,
  FitVerdict,
  ModelSources,
  SourceProbe,
  SourceStatus,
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
export {
  CONTEXT_STEPS,
  contextWindowFor,
  fitContextWindow,
  type ContextFitInput,
} from './context-fit'
export {
  HF_BASE,
  MODELSCOPE_FILE_BASE,
  chooseSource,
  hfFileUrl,
  mirrorFileUrl,
  modelFileUrls,
  modelscopeFileUrl,
  isValidMirrorBase,
} from './sources'
export type { ResolvedSource } from './sources'
export { LLM_CATALOG } from './catalog'
export {
  DEFAULT_LOCAL_PRIORITY,
  LOCAL_ENDPOINT_ID,
  LOCAL_PRIORITIES,
  localOnlyBlocked,
  resolveProvider,
} from './priority'
export type { LocalPriority, ProviderChoice } from './priority'
export { localReady, setLocalReadinessProbe } from './readiness'
export { isLocalEndpointFailure } from './failure'

export { DECISION_CATALOG, isDecisionModel, recommendDecision } from './decision'
export type { DecisionPick } from './decision'

export { SYSTEMONE_PROBE, buildSystemOneRequest, parseSystemOneResponse } from './systemone'
export type {
  SystemOneAnswer,
  SystemOneQuestion,
  SystemOneRequest,
  SystemOneResponse,
} from './systemone'

export {
  DECISION_STATE_MAX_CHARS,
  SKILL_PACKS,
  buildSkillQuestion,
  candidateSkills,
  decisionState,
  readSkillDecision,
} from './skills'
export type { SkillApp, SkillDecision, SkillNeeds, SkillRisk, SkillSpec } from './skills'

export { overallBudget, promptBudget, toolTokens } from './prompt-budget'
export type { PromptBudget } from './prompt-budget'
