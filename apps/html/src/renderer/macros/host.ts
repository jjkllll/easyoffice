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
import type { HtmlDocAccess } from '../ai/tools'

/**
 * The html capability provider: macro steps reuse the same `apply_ops` batch the
 * AI panel and the toolbar/inspector use (one compile + patch, one undo step).
 */

export const HTML_OPS = 'html.ops'

const USAGE = [
  'str_replace {op:"str_replace", old, new, sid?, replace_all?} — exact-match text/markup replacement (old must match once)',
  'replace_element {op:"replace_element", sid, html}',
  'set_inner_html {op:"set_inner_html", sid, html}',
  'set_text {op:"set_text", sid, text}',
  'set_text_node {op:"set_text_node", sid, text}',
  'insert_html {op:"insert_html", html, parent_sid?, before_sid?, after_sid?}',
  'remove {op:"remove", sid}',
  'move {op:"move", sid, parent_sid?, before_sid?, after_sid?}',
  'set_attr {op:"set_attr", sid, name, value}',
  'set_style {op:"set_style", sid, props}',
  'set_tag {op:"set_tag", sid, tag}',
  'wrap_text {op:"wrap_text", ...} / unwrap {op:"unwrap", sid}',
  'sids come from get_outline / read_source.',
].join('\n')

export function htmlMacroCatalog(): MacroCatalog {
  return createCatalog([
    { id: HTML_OPS, version: 1, kind: 'htmlOps', label: 'HTML document ops', usage: USAGE },
  ])
}

export function validateHtmlMacro(macro: MacroDoc): string[] {
  return validateMacro(macro, { app: 'html', catalog: htmlMacroCatalog() }).map(
    (issue) => `${issue.at}: ${issue.message}`,
  )
}

export interface HtmlMacroDeps {
  access: Pick<HtmlDocAccess, 'applyOps'>
}

export interface HtmlMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

export async function runHtmlMacro(
  macro: MacroDoc,
  deps: HtmlMacroDeps,
  opts: HtmlMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const issues = validateHtmlMacro(macro)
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
      htmlOps: (step, ctx) => {
        const ops = step.ops
        if (!Array.isArray(ops) || ops.length === 0) {
          return { ok: false, error: 'htmlOps step has no ops' }
        }
        if (ctx.dryRun) {
          return { ok: true, changed: 0, summary: 'dry run: HTML ops are compiled on apply' }
        }
        const outcome = deps.access.applyOps(ops as never, 'macro')
        if (outcome.ok) return { ok: true, changed: ops.length }
        const reason = outcome.errors
          .map((error) => error.message)
          .slice(0, 3)
          .join('; ')
        return { ok: false, error: reason || 'the document rejected the operations' }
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
