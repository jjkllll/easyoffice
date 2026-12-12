/**
 * Macro documents: declarative, data-only extension points.
 *
 * A macro never carries code. It names capabilities the hosting app compiled in
 * (see MacroCapability) and passes them JSON-Schema-checked parameters, so an
 * installed build can grow new buttons without loading third-party scripts.
 */

/** Apps a macro can belong to. `any` is reserved for cross-app macros (not enabled yet). */
export type MacroApp =
  'docs' | 'sheets' | 'slides' | 'pdf' | 'markdown' | 'html' | 'image' | 'home' | 'any'

/** What the macro operates on. The host decides whether it is currently applicable. */
export type MacroScope =
  'selection' | 'document' | 'block' | 'sheet-range' | 'slide' | 'page' | 'image' | 'files'

/** Which executor lane one step goes through. */
export type MacroStepKind =
  | 'docOps'
  | 'sheetOps'
  | 'slideOps'
  | 'pdfOps'
  | 'mdOps'
  | 'htmlOps'
  | 'imageOps'
  | 'cli'
  | 'fs'
  | 'ai'
  | 'aiAgent'
  | 'human'

/** Capabilities a step may require: write mutates the artifact, destructive cannot be undone. */
export type MacroConfirm = 'write' | 'destructive'

/** Who authored the macro; model-authored macros must be confirmed before their first run. */
export type MacroOrigin = 'user' | 'model'

export interface MacroBudget {
  /** model round-trips allowed across the whole run (default 30) */
  modelCalls?: number
  /** wall-clock budget for the whole run (default 10 minutes) */
  wallclockMs?: number
}

export interface MacroInput {
  name: string
  type: 'text' | 'dir' | 'file' | 'select'
  label?: string
  required?: boolean
  default?: string
  options?: string[]
}

/** Batch expansion over files (P2): the runner iterates and rebinds scope.file. */
export interface MacroForEach {
  /** variable that holds the collection, e.g. "${inputs.dir}" */
  over: string
  glob?: string
  as?: string
}

export interface MacroStep {
  /** stable id so later steps can reference this step's output */
  id?: string
  kind: MacroStepKind
  /** capability payload for the ops lanes (validated by the host, not here) */
  ops?: unknown[]
  /** free-form parameters for the other lanes */
  input?: Record<string, unknown>
  /** condition expression; only "${...} == literal" comparisons are supported */
  when?: string
  onError?: 'stop' | 'continue' | 'skip'
  timeoutMs?: number
}

export interface MacroDoc {
  id: string
  app: MacroApp
  name: string
  description?: string
  version: number
  /** capability requirements, e.g. ["docs.ops@1"] */
  requires?: string[]
  scope: MacroScope
  inputs?: MacroInput[]
  forEach?: MacroForEach
  steps: MacroStep[]
  budget?: MacroBudget
  requiresConfirm?: MacroConfirm[]
  origin?: MacroOrigin
  enabled?: boolean
}

/** One problem found while parsing/validating; `at` points at the JSON path (e.g. "steps[1].kind"). */
export interface MacroIssue {
  at: string
  message: string
}

export interface ParsedMacro {
  macro: MacroDoc
  raw: string
  /** comment lines found outside strings; a sudden drop means a model edit ate them */
  commentLines: number
  issues: MacroIssue[]
}

/** A capability the host app registered at startup. */
export interface MacroCapability {
  /** namespaced id, e.g. "docs.ops" */
  id: string
  /** integer version; a macro requiring @2 refuses to load on a host exposing @1 */
  version: number
  kind: MacroStepKind
  label: string
  /** editor reference line(s): op signatures, examples */
  usage?: string
}

export interface MacroCatalog {
  readonly capabilities: readonly MacroCapability[]
  get(id: string): MacroCapability | undefined
}

export interface MacroListEntry {
  macro: MacroDoc
  /** shipped template: read-only until copied into the user's folder */
  builtin: boolean
  file?: string
  /** raw JSON5, so the editor opens the exact text (comments included) */
  text?: string
}

export interface MacroListError {
  file: string
  message: string
}

export interface MacroListResult {
  macros: MacroListEntry[]
  errors: MacroListError[]
}

export interface MacroSaveResult {
  ok: boolean
  id?: string
  error?: string
  issues?: MacroIssue[]
}

export interface MacroHistoryVersion {
  /** ISO-ish save stamp taken from the archived file name */
  savedAt: string
  text: string
}

export interface MacroHistoryResult {
  ok: boolean
  versions: MacroHistoryVersion[]
  error?: string
}

/** One main-process lane call (the renderer cannot spawn or touch the disk itself). */
export interface MacroStepRequest {
  requestId: string
  kind: 'cli' | 'fs' | 'ai'
  input: Record<string, unknown>
  timeoutMs?: number
}

export interface MacroStepOutcome {
  ok: boolean
  changed?: number
  summary?: string
  output?: string
  error?: string
  data?: unknown
}

export interface MacroFileRef {
  path: string
  name: string
  /** file name without its extension */
  stem: string
  ext: string
  sizeBytes: number
}

export interface MacroExpandRequest {
  dir: string
  glob: string
  limit?: number
}

export interface MacroExpandResult {
  ok: boolean
  files: MacroFileRef[]
  truncated?: boolean
  error?: string
}

export interface MacroPickDirResult {
  ok: boolean
  path?: string
  error?: string
}

export interface MacroDeleteResult {
  ok: boolean
  error?: string
}

/** Exposed to renderers as `window.macroApi` through the preload bridge. */
export interface MacroBridge {
  list(): Promise<MacroListResult>
  save(text: string): Promise<MacroSaveResult>
  remove(id: string): Promise<MacroDeleteResult>
  /** previous versions of one macro, newest first (at most 5) */
  history(id: string): Promise<MacroHistoryResult>
  /** run one cli/fs lane in the main process */
  runStep(request: MacroStepRequest): Promise<MacroStepOutcome>
  /** ask the main process to kill the child behind a running step */
  cancelStep(requestId: string): Promise<void>
  /** expand a folder glob into file records for forEach */
  expand(request: MacroExpandRequest): Promise<MacroExpandResult>
  /** native folder picker for a dir input */
  pickDir(): Promise<MacroPickDirResult>
  /** append one run record to the local ndjson log */
  logRun(entry: unknown): Promise<void>
  /** saved display order of one app's macros (ids); unknown ids are dropped */
  getOrder(app: string): Promise<string[]>
  /** persist that order; later lists follow it */
  setOrder(app: string, ids: string[]): Promise<void>
  /** bring back every builtin template the user removed */
  restoreBuiltins(): Promise<void>
  /** reveal the macro folder (or its logs subfolder) in the OS file manager */
  openFolder(which?: 'macros' | 'logs'): Promise<void>
  onChanged(handler: () => void): () => void
}

export const MACRO_CHANNELS = {
  list: 'macros:list',
  save: 'macros:save',
  delete: 'macros:delete',
  changed: 'macros:changed',
  history: 'macros:history',
  runStep: 'macros:run-step',
  cancelStep: 'macros:cancel-step',
  expand: 'macros:expand',
  pickDir: 'macros:pick-dir',
  logRun: 'macros:log-run',
  openFolder: 'macros:open-folder',
  getOrder: 'macros:get-order',
  restoreBuiltins: 'macros:restore-builtins',
  setOrder: 'macros:set-order',
} as const
