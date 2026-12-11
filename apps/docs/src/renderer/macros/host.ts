import type { Editor } from '@tiptap/core'
import {
  allowedRootsFromInputs,
  createCatalog,
  runBridgeStep,
  runMacro,
  validateMacro,
  type MacroCatalog,
  type MacroDoc,
  type MacroRunEvent,
  type MacroRunReport,
} from '../../../../../packages/macros/src'
import { executeOps, opCatalog } from '../ai/ops'

/**
 * The docs capability provider: the ops the document editor already compiled in
 * become the vocabulary a macro may compose. No new operation is introduced
 * here — the macro reuses the same `executeOps` batch the AI panel calls, which
 * is what makes a macro run one undo step and keeps hidden UI-only ops hidden
 * (source 'macro' is not 'ui').
 *
 * File lanes (cli/fs) run in the shell main process: the renderer has no spawn
 * and no disk access, so the host forwards each step over IPC and the runner
 * keeps sequencing, budgets and reports.
 */

export const DOCS_OPS = 'docs.ops'

export function docsMacroCatalog(): MacroCatalog {
  return createCatalog([
    {
      id: DOCS_OPS,
      version: 1,
      kind: 'docOps',
      label: 'document formatting/structure ops (apply_ops batch)',
      usage: opCatalog()
        .map((op) => op.signature)
        .join('\n'),
    },
  ])
}

/** Capability-level validation for one macro (the store already checked the shape). */
export function validateDocsMacro(macro: MacroDoc): string[] {
  // app:"any" runs here as a file pipeline: headless lanes plus this window's own
  // docOps (they act on the document that launched the macro)
  return validateMacro(macro, {
    app: 'docs',
    catalog: docsMacroCatalog(),
    allowCrossApp: true,
  }).map((issue) => `${issue.at}: ${issue.message}`)
}

export interface DocsMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  /** values for the macro's declared inputs (the bar prompts for them) */
  inputs?: Record<string, unknown>
  /** retry path: reuse these batch items instead of expanding the folder again */
  forEachItems?: unknown[]
  onEvent?: (event: MacroRunEvent) => void
}

/** Run a docs macro against the live editor; always resolves with a report. */
export async function runDocsMacro(
  editor: Editor,
  macro: MacroDoc,
  opts: DocsMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const allowedRoots = allowedRootsFromInputs(opts.inputs ?? {})
  const bridge = window.macroApi
  const issues = validateDocsMacro(macro)
  if (issues.length > 0) return failedReport(macro, issues.join('; '), dryRun)

  let forEachItems: unknown[] | undefined = opts.forEachItems
  if (macro.forEach && !forEachItems) {
    const bridge = window.macroApi
    if (!bridge) return failedReport(macro, 'the macro host is unavailable in this window', dryRun)
    const dir = typeof opts.inputs?.dir === 'string' ? opts.inputs.dir : ''
    if (!dir) return failedReport(macro, 'this macro needs a folder', dryRun)
    const expanded = await bridge.expand({ dir, glob: macro.forEach.glob ?? '**/*' })
    if (!expanded.ok)
      return failedReport(macro, expanded.error ?? 'could not list the folder', dryRun)
    if (expanded.files.length === 0) {
      return failedReport(macro, 'no file in that folder matches the macro', dryRun)
    }
    forEachItems = expanded.files
  }

  // File batches are safe to overlap; a step that touches the open editor is not.
  const fileOnly = macro.steps.every(
    (step) => step.kind === 'cli' || step.kind === 'fs' || step.kind === 'ai',
  )
  const report = await runMacro(macro, {
    dryRun,
    ...(fileOnly ? { maxParallelItems: 3 } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    scope: {
      inputs: opts.inputs ?? {},
      ...(forEachItems ? { forEachItems } : {}),
    },
    lanes: {
      docOps: (step, ctx) => {
        const outcome = executeOps(editor, step.ops ?? [], {
          dryRun: ctx.dryRun,
          source: 'macro',
        })
        const changed = outcome.results.reduce((total, result) => total + result.changed, 0)
        return {
          ok: outcome.ok,
          changed,
          summary: outcome.summary,
          ...(outcome.error ? { error: outcome.error } : {}),
          ...(ctx.dryRun && outcome.plan ? { data: { plan: outcome.plan } } : {}),
        }
      },
      cli: (step) =>
        bridge
          ? runBridgeStep({ bridge, kind: 'cli', step, dryRun, signal: opts.signal, allowedRoots })
          : { ok: false, error: 'the macro host is unavailable in this window' },
      fs: (step) =>
        bridge
          ? runBridgeStep({ bridge, kind: 'fs', step, dryRun, signal: opts.signal, allowedRoots })
          : { ok: false, error: 'the macro host is unavailable in this window' },
      ai: (step) =>
        bridge
          ? runBridgeStep({ bridge, kind: 'ai', step, dryRun, signal: opts.signal, allowedRoots })
          : { ok: false, error: 'the macro host is unavailable in this window' },
    },
  })
  if (macro.forEach && forEachItems) {
    lastBatch.set(macro.id, { items: forEachItems, failed: report.failedIterations ?? [] })
  }
  return report
}

/** Items of the last batch run that failed; the bar's "retry failed" entry point. */
const lastBatch = new Map<string, { items: unknown[]; failed: number[] }>()

export function failedBatchCount(macro: MacroDoc): number {
  return lastBatch.get(macro.id)?.failed.length ?? 0
}

/** Re-run only the files whose steps failed in the previous batch run. */
export async function retryDocsMacro(
  editor: Editor,
  macro: MacroDoc,
  opts: DocsMacroRunOptions = {},
): Promise<MacroRunReport> {
  const last = lastBatch.get(macro.id)
  if (!last || last.failed.length === 0) {
    return failedReport(macro, 'nothing to retry', false)
  }
  const items = last.failed.map((index) => last.items[index]).filter((item) => item !== undefined)
  return runDocsMacro(editor, macro, { ...opts, forEachItems: items })
}

function failedReport(macro: MacroDoc, message: string, dryRun: boolean): MacroRunReport {
  return {
    ok: false,
    macroId: macro.id,
    dryRun,
    changed: 0,
    steps: [],
    stop: { reason: 'error', message },
  }
}
