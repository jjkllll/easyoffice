export type {
  MacroApp,
  MacroBudget,
  MacroBridge,
  MacroCapability,
  MacroCatalog,
  MacroConfirm,
  MacroDeleteResult,
  MacroDoc,
  MacroForEach,
  MacroInput,
  MacroIssue,
  MacroListEntry,
  MacroListError,
  MacroListResult,
  MacroExpandRequest,
  MacroExpandResult,
  MacroFileRef,
  MacroHistoryResult,
  MacroHistoryVersion,
  MacroOrigin,
  MacroPickDirResult,
  MacroSaveResult,
  MacroScope,
  MacroStep,
  MacroStepKind,
  MacroStepOutcome,
  MacroStepRequest,
  ParsedMacro,
} from './types'
export { MACRO_CHANNELS } from './types'

export { parseMacro, countCommentLines, MACRO_MAX_BYTES } from './parse'
export { commentDropWarning } from './comments'
export { confirmNeed } from './confirm'
export type { MacroConfirmNeed } from './confirm'
export type { MacroParseOutcome, ParseFailure, ParseSuccess } from './parse'

export {
  capabilityReference,
  checkRequirement,
  createCatalog,
  parseRequirement,
  stepKindFor,
} from './catalog'
export type { RequirementCheck } from './catalog'

export { isEnabled, validateMacro } from './schema'
export type { ValidateOptions } from './schema'

export { interpolateAll, interpolateString, evaluateWhen, resolvePath } from './vars'
export type { InterpolationResult } from './vars'

export { createBudget, DEFAULT_MODEL_CALLS, DEFAULT_WALLCLOCK_MS } from './budget'
export type { BudgetState } from './budget'

export { runMacro } from './runner'
export type {
  MacroLane,
  MacroLaneContext,
  MacroRunEvent,
  MacroRunOptions,
  MacroRunReport,
  MacroRunScope,
  MacroStepReport,
  MacroStopReason,
  StepResult,
} from './runner'

export { createMacroBridge } from './preload'
export type { MacroIpcRenderer } from './preload'

export { allowedRootsFromInputs, isInsideRoot, runBridgeStep, runHeadlessMacro } from './headless'
export type { BridgeLaneKind, HeadlessRunOptions, StepOutcome } from './headless'
export { summarizeRun } from './run-log'
export type { MacroRunLogEntry } from './run-log'
export { BUILTIN_MACROS } from './templates'
export type { BuiltinMacroTemplate } from './templates'
