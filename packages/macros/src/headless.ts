import type { MacroBridge, MacroDoc, MacroStep, MacroStepKind } from './types'
import { runMacro, type MacroRunEvent, type MacroRunReport } from './runner'

/**
 * Lanes that need nothing from a window: the bundled CLI, a few file moves, and
 * one non-streaming model call. Every host that can run file-level macros (an
 * editor panel, the home screen's macro library) shares this implementation so
 * the root guard and the step plumbing cannot drift apart.
 */

export type BridgeLaneKind = Extract<MacroStepKind, 'cli' | 'fs' | 'ai'>

export interface StepOutcome {
  ok: boolean
  changed?: number
  summary?: string
  error?: string
  data?: unknown
}

/** Absolute paths the user supplied at run time: the only writable roots. */
export function allowedRootsFromInputs(inputs: Record<string, unknown>): string[] {
  const roots: string[] = []
  for (const value of Object.values(inputs)) {
    if (typeof value !== 'string' || !value) continue
    if (!/^(?:[a-zA-Z]:[\\/]|\\{2}[^\\/]|[\\/])/.test(value)) continue
    roots.push(value.replace(/[\\/]+$/, ''))
  }
  return roots
}

export function isInsideRoot(path: string, root: string): boolean {
  const clean = (value: string): string =>
    value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const target = clean(path)
  const base = clean(root)
  return target === base || target.startsWith(`${base}/`)
}

/**
 * Run one bridge lane step. The macro must declare its roots and every one of
 * them has to sit inside a folder the user chose for this run; the main process
 * then enforces exactly those roots.
 */
export async function runBridgeStep(args: {
  bridge: MacroBridge
  kind: BridgeLaneKind
  step: MacroStep
  dryRun: boolean
  signal?: AbortSignal | undefined
  allowedRoots: readonly string[]
}): Promise<StepOutcome> {
  const { bridge, kind, step, dryRun, signal, allowedRoots } = args
  if (dryRun) return { ok: true, changed: 0, summary: `dry run: ${kind} step not executed` }

  // only the file lanes touch disk; the ai lane needs no roots
  if (kind !== 'ai') {
    const declared = Array.isArray(step.input?.roots)
      ? (step.input.roots as unknown[]).filter((root): root is string => typeof root === 'string')
      : []
    if (declared.length === 0) {
      return { ok: false, error: `${kind} step: the macro does not declare where it may write` }
    }
    const outside = declared.filter(
      (root) => !allowedRoots.some((allowed) => isInsideRoot(root, allowed)),
    )
    if (outside.length > 0) {
      return {
        ok: false,
        error: `${kind} step: ${outside.join(', ')} is not inside the folder chosen for this run`,
      }
    }
  }

  const requestId = crypto.randomUUID()
  const cancel = (): void => {
    void bridge.cancelStep(requestId)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const outcome = await bridge.runStep({
      requestId,
      kind,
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

export interface HeadlessRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

/**
 * Run a macro that needs no editor window (cli/fs/ai steps only). Expands its
 * folder batch through the bridge, enforces the roots guard on every step, and
 * overlaps batch items three at a time — safe here because nothing shared is
 * being edited.
 */
export async function runHeadlessMacro(
  macro: MacroDoc,
  bridge: MacroBridge,
  opts: HeadlessRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const allowedRoots = allowedRootsFromInputs(opts.inputs ?? {})
  let forEachItems: unknown[] | undefined
  if (macro.forEach) {
    const dir = typeof opts.inputs?.dir === 'string' ? opts.inputs.dir : ''
    if (!dir) return failed(macro, dryRun, 'this macro needs a folder')
    const expanded = await bridge.expand({ dir, glob: macro.forEach.glob ?? '**/*' })
    if (!expanded.ok) return failed(macro, dryRun, expanded.error ?? 'could not list the folder')
    if (expanded.files.length === 0) {
      return failed(macro, dryRun, 'no file in that folder matches the macro')
    }
    forEachItems = expanded.files
  }
  return runMacro(macro, {
    dryRun,
    maxParallelItems: 3,
    ...(opts.signal ? { signal: opts.signal } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    scope: {
      inputs: opts.inputs ?? {},
      ...(forEachItems ? { forEachItems } : {}),
    },
    lanes: {
      cli: (step) =>
        runBridgeStep({ bridge, kind: 'cli', step, dryRun, signal: opts.signal, allowedRoots }),
      fs: (step) =>
        runBridgeStep({ bridge, kind: 'fs', step, dryRun, signal: opts.signal, allowedRoots }),
      ai: (step) =>
        runBridgeStep({ bridge, kind: 'ai', step, dryRun, signal: opts.signal, allowedRoots }),
    },
  })
}

function failed(macro: MacroDoc, dryRun: boolean, message: string): MacroRunReport {
  return {
    ok: false,
    macroId: macro.id,
    dryRun,
    changed: 0,
    steps: [],
    stop: { reason: 'error', message },
  }
}
