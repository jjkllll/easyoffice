import {
  createCatalog,
  runMacro,
  validateMacro,
  type MacroCatalog,
  type MacroDoc,
  type MacroRunEvent,
  type MacroRunReport,
  type MacroStep,
} from '../../../../../packages/macros/src'

/**
 * The sheets capability provider: macro steps name the workbook DSL operations
 * the app already executes for the AI panel and the ribbon. `sheetId: "$active"`
 * (or an omitted sheetId) resolves to the active worksheet at run time, so a
 * macro written once keeps working on whichever sheet is open.
 */

export const SHEETS_OPS = 'sheets.ops'

const USAGE = [
  'sheetId: "$active" is replaced with the active worksheet id.',
  'format_range {op, sheetId, range:"A1:C1", format:{bold, italic, underline, fontFamily, fontSize, fontColor, fillColor, numberFormat, horizontalAlign, verticalAlign, wrapText, textRotation, indent, border}}',
  'set_freeze {op, sheetId, rows, columns}',
  'sort_range {op, sheetId, range, byColumn, order:"asc"|"desc", hasHeader?}',
  'merge_cells / unmerge_cells {op, sheetId, range}',
  'set_col_width {op, sheetId, column, count?, widthPx}',
  'set_row_height {op, sheetId, row, count?, heightPoints}',
  'set_rows_hidden / set_cols_hidden {op, sheetId, row|column, count?, hidden}',
  'Full field tables live in the app guide (AI panel → load_guide: formatting / layout).',
].join('\n')

export function sheetsMacroCatalog(): MacroCatalog {
  return createCatalog([
    {
      id: SHEETS_OPS,
      version: 1,
      kind: 'sheetOps',
      label: 'workbook operations (propose_operations DSL)',
      usage: USAGE,
    },
  ])
}

export function validateSheetsMacro(macro: MacroDoc): string[] {
  return validateMacro(macro, { app: 'sheets', catalog: sheetsMacroCatalog() }).map(
    (issue) => `${issue.at}: ${issue.message}`,
  )
}

export interface SheetsMacroDeps {
  /** Applies one batch through the workbook executor; resolves with the app's outcome. */
  applyOps(ops: readonly unknown[]): Promise<{ ok: boolean; reason?: string }>
  activeSheetId(): string | undefined
}

export interface SheetsMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

const ACTIVE = '$active'

export async function runSheetsMacro(
  macro: MacroDoc,
  deps: SheetsMacroDeps,
  opts: SheetsMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const issues = validateSheetsMacro(macro)
  if (issues.length > 0) {
    return {
      ok: false,
      macroId: macro.id,
      dryRun,
      changed: 0,
      steps: [],
      stop: { reason: 'error', message: issues.join('; ') },
    }
  }
  return runMacro(macro, {
    dryRun,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    scope: { inputs: opts.inputs ?? {} },
    lanes: {
      sheetOps: async (step, ctx) => {
        if (ctx.dryRun) {
          return {
            ok: true,
            changed: 0,
            summary: 'dry run: workbook ops are not validated without the grid',
          }
        }
        const ops = Array.isArray(step.ops) ? step.ops : []
        if (ops.length === 0) return { ok: false, error: 'sheetOps step has no ops' }
        const active = deps.activeSheetId()
        const resolved = ops.map((raw) => {
          if (!raw || typeof raw !== 'object') return raw
          const op = raw as Record<string, unknown>
          if (op.sheetId !== undefined && op.sheetId !== ACTIVE) return op
          return active ? { ...op, sheetId: active } : op
        })
        if (!active) {
          const unresolved = ops.some((raw) => {
            const sheetId =
              raw && typeof raw === 'object' ? (raw as { sheetId?: unknown }).sheetId : undefined
            return sheetId === undefined || sheetId === ACTIVE
          })
          if (unresolved) return { ok: false, error: 'no active worksheet' }
        }
        const outcome = await deps.applyOps(resolved)
        return {
          ok: outcome.ok,
          changed: outcome.ok ? ops.length : 0,
          ...(outcome.ok
            ? {}
            : { error: outcome.reason ?? 'the workbook rejected the operations' }),
        }
      },
      ai: (step, _ctx) => runAiStep(step, dryRun, opts.signal),
    },
  })
}

async function runAiStep(
  step: MacroStep,
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<{ ok: boolean; changed?: number; summary?: string; error?: string; data?: unknown }> {
  if (dryRun) return { ok: true, changed: 0, summary: 'dry run: ai step not executed' }
  const bridge = window.macroApi
  if (!bridge) return { ok: false, error: 'the macro host is unavailable in this window' }
  const requestId = crypto.randomUUID()
  const cancel = (): void => {
    void bridge.cancelStep(requestId)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const outcome = await bridge.runStep({
      requestId,
      kind: 'ai',
      input: (step.input ?? {}) as Record<string, unknown>,
      ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
    })
    return {
      ok: outcome.ok,
      changed: outcome.changed ?? 0,
      ...(outcome.summary ? { summary: outcome.summary } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(outcome.data !== undefined ? { data: outcome.data } : {}),
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
