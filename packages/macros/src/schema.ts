import { checkRequirement, stepKindFor } from './catalog'
import type { MacroCatalog, MacroDoc, MacroIssue } from './types'

export interface ValidateOptions {
  /** the app validating: its own kinds are accepted, other apps' ops kinds are rejected */
  app: MacroDoc['app']
  catalog: MacroCatalog
  /** structural validation only (the main-process store does not know app ops) */
  skipCapabilities?: boolean
  /** P3: agentic steps are refused unless the macro (or the host) opted in */
  allowAgent?: boolean
  /**
   * This host may run `app: "any"` macros. Such a macro may use the host's own
   * ops kind plus the headless lanes; kinds belonging to other windows are
   * refused (driving another window needs the router, which does not exist).
   */
  allowCrossApp?: boolean
}

const TOP_LEVEL = new Set([
  'id',
  'app',
  'name',
  'description',
  'version',
  'requires',
  'scope',
  'inputs',
  'forEach',
  'steps',
  'budget',
  'requiresConfirm',
  'origin',
  'enabled',
])

const STEP_KEYS = new Set(['id', 'kind', 'ops', 'input', 'when', 'onError', 'timeoutMs'])
const SCOPES = new Set([
  'selection',
  'document',
  'block',
  'sheet-range',
  'slide',
  'page',
  'image',
  'files',
])
const APP_IDS = new Set(['docs', 'sheets', 'slides', 'pdf', 'markdown', 'html', 'image', 'home'])
/** kinds that only exist inside an editor window */
const EDITOR_KINDS = new Set([
  'docOps',
  'sheetOps',
  'slideOps',
  'pdfOps',
  'mdOps',
  'htmlOps',
  'imageOps',
])
const ORIGINS = new Set(['user', 'model'])
const CONFIRMS = new Set(['write', 'destructive'])
const ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
const MAX_STEPS = 64
const MAX_OPS = 200

/**
 * Structural validation of one macro against a host catalog. Pure: the caller
 * still has to prove selectors/ops against the live editor (dry run) before
 * offering the button, but everything that can be decided from the document
 * text alone is decided here.
 */
export function validateMacro(macro: MacroDoc, opts: ValidateOptions): MacroIssue[] {
  const issues: MacroIssue[] = []
  const add = (at: string, message: string): void => {
    issues.push({ at, message })
  }

  for (const key of Object.keys(macro)) {
    if (!TOP_LEVEL.has(key)) add(key, `unknown field "${key}"`)
  }

  if (typeof macro.id !== 'string' || !ID_PATTERN.test(macro.id) || macro.id.length > 96) {
    add('id', 'id must be lowercase letters/digits separated by "." or "-" (max 96)')
  }
  if (typeof macro.app !== 'string') {
    add('app', 'app is required')
  } else if (macro.app === 'any') {
    if (!opts.allowCrossApp) add('app', 'cross-app macros are not available in this build')
  } else if (!APP_IDS.has(macro.app)) {
    add('app', `unknown app "${macro.app}"`)
  } else if (macro.app !== opts.app) {
    // an app:any macro is loaded by whichever host offers it
    add('app', `this macro targets "${macro.app}" but is being loaded by "${opts.app}"`)
  }
  if (typeof macro.name !== 'string' || !macro.name.trim() || macro.name.length > 80) {
    add('name', 'name must be 1-80 characters')
  }
  if (macro.description !== undefined && typeof macro.description !== 'string') {
    add('description', 'description must be text')
  }
  if (!Number.isInteger(macro.version) || macro.version < 1) {
    add('version', 'version must be a positive integer')
  }
  if (!SCOPES.has(macro.scope)) add('scope', `scope must be one of: ${[...SCOPES].join(', ')}`)

  if (macro.requires !== undefined) {
    if (!Array.isArray(macro.requires) || macro.requires.length > 8) {
      add('requires', 'requires must be an array of at most 8 capability ids')
    } else {
      macro.requires.forEach((requirement, index) => {
        if (typeof requirement !== 'string') {
          add(`requires[${index}]`, 'capability requirement must be text')
          return
        }
        if (!opts.skipCapabilities) {
          const check = checkRequirement(opts.catalog, requirement)
          if (!check.ok) add(`requires[${index}]`, check.message ?? 'unsupported capability')
        }
      })
    }
  }

  if (macro.inputs !== undefined) {
    if (!Array.isArray(macro.inputs) || macro.inputs.length > 16) {
      add('inputs', 'inputs must be an array of at most 16 declarations')
    } else {
      macro.inputs.forEach((input, index) => {
        if (typeof input !== 'object' || input === null) {
          add(`inputs[${index}]`, 'input declaration must be an object')
          return
        }
        if (typeof (input as { name?: unknown }).name !== 'string') {
          add(`inputs[${index}].name`, 'name is required')
        }
        const type = (input as { type?: unknown }).type
        if (type !== 'text' && type !== 'dir' && type !== 'file' && type !== 'select') {
          add(`inputs[${index}].type`, 'type must be text, dir, file or select')
        }
      })
    }
  }

  if (macro.forEach !== undefined) {
    const forEach = macro.forEach
    if (typeof forEach !== 'object' || forEach === null || typeof forEach.over !== 'string') {
      add('forEach', 'forEach requires an "over" expression')
    }
  }

  if (!Array.isArray(macro.steps) || macro.steps.length === 0) {
    add('steps', 'steps must be a non-empty array')
  } else if (macro.steps.length > MAX_STEPS) {
    add('steps', `at most ${MAX_STEPS} steps`)
  } else {
    const ownKind = stepKindFor(macro.app)
    macro.steps.forEach((step, index) => {
      const at = `steps[${index}]`
      if (typeof step !== 'object' || step === null) {
        add(at, 'step must be an object')
        return
      }
      for (const key of Object.keys(step)) {
        if (!STEP_KEYS.has(key)) add(`${at}.${key}`, `unknown step field "${key}"`)
      }
      const kind = (step as { kind?: unknown }).kind
      // headless lanes, plus the *validating* app's own ops kind (it runs them itself)
      const allowed = new Set<string>([ownKind ?? '', 'ai', 'human', 'cli', 'fs'])
      allowed.delete('')
      if (typeof kind === 'string' && EDITOR_KINDS.has(kind) && !allowed.has(kind)) {
        add(
          `${at}.kind`,
          `"${kind}" belongs to another app's window; a cross-app macro cannot drive it (open-app steps arrive with the window router)`,
        )
      } else if (kind === 'aiAgent' && !opts.allowAgent) {
        add(`${at}.kind`, 'agent steps require explicit opt-in (allowAgent)')
      } else if (kind !== 'aiAgent' && (typeof kind !== 'string' || !allowed.has(kind))) {
        add(
          `${at}.kind`,
          `kind must be one of: ${[...allowed].join(', ')}${macro.app === 'docs' ? '' : ''}`,
        )
      }
      if (
        kind === 'docOps' ||
        kind === 'sheetOps' ||
        kind === 'slideOps' ||
        kind === 'pdfOps' ||
        kind === 'mdOps' ||
        kind === 'htmlOps' ||
        kind === 'imageOps'
      ) {
        const ops = (step as { ops?: unknown }).ops
        if (!Array.isArray(ops) || ops.length === 0) {
          add(`${at}.ops`, 'ops must be a non-empty array')
        } else if (ops.length > MAX_OPS) {
          add(`${at}.ops`, `at most ${MAX_OPS} ops per step`)
        }
      }
      const onError = (step as { onError?: unknown }).onError
      if (
        onError !== undefined &&
        onError !== 'stop' &&
        onError !== 'continue' &&
        onError !== 'skip'
      ) {
        add(`${at}.onError`, 'onError must be stop, continue or skip')
      }
      const timeout = (step as { timeoutMs?: unknown }).timeoutMs
      if (
        timeout !== undefined &&
        (typeof timeout !== 'number' || timeout < 100 || timeout > 600_000)
      ) {
        add(`${at}.timeoutMs`, 'timeoutMs must be 100-600000')
      }
    })
  }

  if (macro.budget !== undefined) {
    const budget = macro.budget
    if (typeof budget !== 'object' || budget === null) {
      add('budget', 'budget must be an object')
    } else {
      const calls = (budget as { modelCalls?: unknown }).modelCalls
      if (
        calls !== undefined &&
        (typeof calls !== 'number' || !Number.isInteger(calls) || calls < 0 || calls > 1000)
      ) {
        add('budget.modelCalls', 'modelCalls must be an integer 0-1000')
      }
      const wall = (budget as { wallclockMs?: unknown }).wallclockMs
      if (wall !== undefined && (typeof wall !== 'number' || wall < 1000 || wall > 86_400_000)) {
        add('budget.wallclockMs', 'wallclockMs must be 1000-86400000')
      }
    }
  }

  if (macro.requiresConfirm !== undefined) {
    if (!Array.isArray(macro.requiresConfirm)) {
      add('requiresConfirm', 'requiresConfirm must be an array')
    } else {
      macro.requiresConfirm.forEach((value, index) => {
        if (typeof value !== 'string' || !CONFIRMS.has(value)) {
          add(
            `requiresConfirm[${index}]`,
            'requiresConfirm entries must be "write" or "destructive"',
          )
        }
      })
    }
  }
  if (
    macro.origin !== undefined &&
    (typeof macro.origin !== 'string' || !ORIGINS.has(macro.origin))
  ) {
    add('origin', 'origin must be user or model')
  }
  if (macro.enabled !== undefined && typeof macro.enabled !== 'boolean') {
    add('enabled', 'enabled must be a boolean')
  }

  return issues
}

/** A disabled macro parses but the host hides its button. */
export function isEnabled(macro: MacroDoc): boolean {
  return macro.enabled !== false
}
