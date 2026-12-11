import type { Editor } from '@tiptap/core'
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
import { OP_SPECS, runOps, validateOps, type FrontmatterAccess } from '../editor/ops'

/**
 * The markdown capability provider: macro steps reuse the same op registry the
 * AI panel and the block menus use. Targets may be `"selection"` (the natural
 * choice for a one-click formatting macro) or explicit block ranges.
 */

export const MD_OPS = 'markdown.ops'

const USAGE = (Object.keys(OP_SPECS) as Array<keyof typeof OP_SPECS>)
  .map((name) => {
    const spec = OP_SPECS[name]
    const fields = Object.keys(spec.fields).map(
      (field) => `${field}${spec.fields[field]!.required ? '' : '?'}`,
    )
    return `${name} { ${fields.join(', ')} } — ${spec.doc}`
  })
  .join('\n')

export function markdownMacroCatalog(): MacroCatalog {
  return createCatalog([
    { id: MD_OPS, version: 1, kind: 'mdOps', label: 'markdown block ops', usage: USAGE },
  ])
}

export function validateMarkdownMacro(macro: MacroDoc): string[] {
  return validateMacro(macro, { app: 'markdown', catalog: markdownMacroCatalog() }).map(
    (issue) => `${issue.at}: ${issue.message}`,
  )
}

export interface MarkdownMacroDeps {
  getEditor(): Editor | null
  getFrontmatter(): string
  setFrontmatter(inner: string): void
}

export interface MarkdownMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

export async function runMarkdownMacro(
  macro: MacroDoc,
  deps: MarkdownMacroDeps,
  opts: MarkdownMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const issues = validateMarkdownMacro(macro)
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
      mdOps: (step, ctx) => {
        const ops = step.ops
        if (!Array.isArray(ops) || ops.length === 0)
          return { ok: false, error: 'mdOps step has no ops' }
        const parsed = validateOps(ops)
        if ('error' in parsed) return { ok: false, error: parsed.error }
        if (ctx.dryRun) return { ok: true, changed: 0, summary: 'dry run: ops validated' }
        const editor = deps.getEditor()
        if (!editor) return { ok: false, error: 'no markdown document is open' }
        const frontmatter: FrontmatterAccess = {
          read: () => deps.getFrontmatter(),
          write: (inner) => deps.setFrontmatter(inner),
        }
        const outcome = runOps(editor, parsed.ops, { source: 'ui', frontmatter })
        const failed = outcome.results.find((result) => !result.ok)
        return {
          ok: !failed,
          changed: outcome.applied,
          ...(failed ? { error: failed.error } : {}),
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
