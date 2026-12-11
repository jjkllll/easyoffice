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
 * The pdf capability provider: macro steps reuse the same `apply_ops` batch the
 * PDF AI panel applies (one transaction, one undo step). `pages: "$all"` expands
 * to every current page, so a document-wide macro works whatever the page count.
 */

export const PDF_OPS = 'pdf.ops'

const USAGE = [
  'apply_ops vocabulary (1-based page numbers):',
  'rotatePages {op:"rotatePages", pages:[page,…]|"$all", dir:90|-90|180}',
  'deletePage {op:"deletePage", page}',
  'setPageOrder {op:"setPageOrder", order:[page,…]|null}',
  'setMetadata {op:"setMetadata", metadata:{title?,author?,subject?,keywords?}|null}',
  'setFormValue / addFormField — form filling and authoring (see the AI panel guide)',
].join('\n')

export function pdfMacroCatalog(): MacroCatalog {
  return createCatalog([
    { id: PDF_OPS, version: 1, kind: 'pdfOps', label: 'PDF apply_ops batch', usage: USAGE },
  ])
}

export function validatePdfMacro(macro: MacroDoc): string[] {
  return validateMacro(macro, { app: 'pdf', catalog: pdfMacroCatalog() }).map(
    (issue) => `${issue.at}: ${issue.message}`,
  )
}

export interface PdfMacroDeps {
  applyOps(ops: readonly unknown[]): { ok: boolean; reason?: string }
  /** validate only, no edits (optional; the lane applies when absent) */
  dryRun?(ops: readonly unknown[]): { ok: boolean; reason?: string }
  pageCount(): number
}

export interface PdfMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

const ALL = '$all'

export async function runPdfMacro(
  macro: MacroDoc,
  deps: PdfMacroDeps,
  opts: PdfMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const issues = validatePdfMacro(macro)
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
      pdfOps: (step, ctx) => {
        const ops = Array.isArray(step.ops) ? step.ops : []
        if (ops.length === 0) return { ok: false, error: 'pdfOps step has no ops' }
        const resolved = ops.map((raw) => resolvePdfOp(raw, deps.pageCount()))
        const outcome = ctx.dryRun
          ? (deps.dryRun?.(resolved) ?? { ok: true })
          : deps.applyOps(resolved)
        return {
          ok: outcome.ok,
          changed: outcome.ok ? ops.length : 0,
          ...(outcome.ok
            ? {}
            : { error: outcome.reason ?? 'the document rejected the operations' }),
        }
      },
      ai: (step, _ctx) => runAiStep(step, dryRun, opts.signal),
    },
  })
}

/** Resolve the friendly placeholders/strings a JSON macro naturally carries. */
export function resolvePdfOp(raw: unknown, pageCount: number): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const op = { ...(raw as Record<string, unknown>) }
  if (op.pages === ALL) op.pages = Array.from({ length: Math.max(1, pageCount) }, (_, i) => i + 1)
  if (op.op === 'rotatePages' && typeof op.dir === 'string') op.dir = Number(op.dir)
  return op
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
