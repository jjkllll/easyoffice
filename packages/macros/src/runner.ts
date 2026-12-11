import { createBudget, type BudgetState } from './budget'
import type { MacroBudget, MacroDoc, MacroStep, MacroStepKind } from './types'
import { evaluateWhen, interpolateAll } from './vars'

export interface StepResult {
  ok: boolean
  /** how many blocks/cells/pages changed (host-reported; 0 for read-only steps) */
  changed?: number
  summary?: string
  error?: string
  /** structured output later steps can reference as ${steps.<id>.data} */
  data?: unknown
}

export interface MacroLaneContext {
  stepIndex: number
  dryRun: boolean
  budget: BudgetState
  signal?: AbortSignal
}

export type MacroLane = (step: MacroStep, ctx: MacroLaneContext) => StepResult | Promise<StepResult>

export interface MacroRunScope {
  inputs?: Record<string, unknown>
  file?: Record<string, unknown>
  /** expanded batch items; when the macro declares forEach the caller supplies these */
  forEachItems?: readonly unknown[]
  /** reference prefix for forEach items (defaults to "file") */
  forEachAs?: string
}

export interface MacroStepReport {
  index: number
  id?: string
  kind: MacroStepKind
  ok: boolean
  skipped?: boolean
  changed: number
  summary?: string
  error?: string
  durationMs: number
  iteration?: number
}

export type MacroStopReason = 'error' | 'budget' | 'cancelled' | 'batch-unsupported'

export interface MacroRunReport {
  ok: boolean
  macroId: string
  dryRun: boolean
  changed: number
  steps: MacroStepReport[]
  stop?: { reason: MacroStopReason; message?: string }
  /** batch items (iteration indexes) with at least one failed step, sorted */
  failedIterations?: number[]
}

export type MacroRunEvent =
  | { type: 'step-start'; index: number; kind: MacroStepKind; iteration?: number }
  | { type: 'step-end'; report: MacroStepReport }
  | { type: 'above-budget'; modelCalls: number; limit: number }

export interface MacroRunOptions {
  lanes: Partial<Record<MacroStepKind, MacroLane>>
  dryRun?: boolean
  budget?: MacroBudget
  scope?: MacroRunScope
  signal?: AbortSignal
  onEvent?: (event: MacroRunEvent) => void
  /** per-step hard timeout when the step itself declares none */
  defaultStepTimeoutMs?: number
  /** how many forEach items run at once (1..4); use only for file/AI lanes, never the open editor */
  maxParallelItems?: number
}

/** Model-calling lanes consume the model-call budget before they run. */
const MODEL_LANES = new Set<MacroStepKind>(['ai', 'aiAgent'])

/**
 * Run one macro: steps in order, each through its lane, with variable
 * interpolation, optional file-batch expansion, per-step timeout, budget
 * accounting and a report. Lanes are injected, so the same runner serves the
 * renderer (editor ops today) and the main process (files/AI later).
 *
 * Never throws for a step failure: the outcome is a report, so the UI can show
 * "stopped at step 3" instead of an unhandled rejection.
 */
export async function runMacro(macro: MacroDoc, opts: MacroRunOptions): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const budget = createBudget(macro.budget ?? opts.budget ?? {})
  const report: MacroRunReport = {
    ok: false,
    macroId: macro.id,
    dryRun,
    changed: 0,
    steps: [],
  }
  const steps = Array.isArray(macro.steps) ? macro.steps : []

  const items: Array<{ index?: number; file?: Record<string, unknown> }> = []
  if (macro.forEach) {
    const forEachItems = opts.scope?.forEachItems
    if (!Authored(forEachItems)) {
      report.stop = {
        reason: 'batch-unsupported',
        message: 'this macro expands over files, which this build cannot run yet',
      }
      return report
    }
    forEachItems.forEach((item, index) => {
      items.push({ index, file: asRecord(item) })
    })
  } else {
    items.push({})
  }
  const forEachAs = macro.forEach?.as ?? 'file'

  const maxParallel = Math.min(Math.max(1, Math.floor(opts.maxParallelItems ?? 1)), 4)
  const perItemReports: MacroStepReport[][] = items.map(() => [])
  let stop: MacroRunReport['stop']

  /** One batch item: its steps run in order; items may overlap when maxParallel > 1. */
  const runItem = async (itemIndex: number): Promise<void> => {
    const item = items[itemIndex]!
    const outputs: Record<string, Record<string, unknown>> = {}
    const push = (step: MacroStepReport): void => {
      perItemReports[itemIndex]!.push(step)
    }
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!
      if (opts.signal?.aborted) {
        stop ??= { reason: 'cancelled' }
        return
      }
      if (budget.wallclockExceeded()) {
        stop ??= { reason: 'budget', message: 'wall-clock budget exhausted' }
        return
      }
      const scope = {
        inputs: opts.scope?.inputs ?? {},
        steps: outputs,
        [forEachAs]: item.file ?? {},
      }
      if (step.when) {
        const condition = evaluateWhen(step.when, scope)
        if (condition.error) {
          push(failedStep(index, step, condition.error, item.index))
          stop ??= { reason: 'error', message: condition.error }
          return
        }
        if (!condition.value) {
          push({
            index,
            ...(step.id ? { id: step.id } : {}),
            kind: step.kind,
            ok: true,
            skipped: true,
            changed: 0,
            durationMs: 0,
            ...(item.index !== undefined ? { iteration: item.index } : {}),
          })
          continue
        }
      }

      const lane = opts.lanes[step.kind]
      if (!lane) {
        const message = `step ${index + 1}: no executor for "${step.kind}"`
        push(failedStep(index, step, message, item.index))
        if ((step.onError ?? 'stop') === 'stop') {
          stop ??= { reason: 'error', message }
          return
        }
        continue
      }
      if (MODEL_LANES.has(step.kind) && !dryRun && !budget.recordModelCall()) {
        opts.onEvent?.({
          type: 'above-budget',
          modelCalls: budget.modelCalls,
          limit: budget.modelCallLimit,
        })
        stop ??= { reason: 'budget', message: 'model-call budget exhausted' }
        return
      }

      const interpolated = interpolateAll({ ...step, ops: step.ops, input: step.input }, scope)
      // a dry run exercises the structure, not values produced by skipped steps
      const missing = dryRun
        ? interpolated.missing.filter((path) => !path.startsWith('steps.'))
        : interpolated.missing
      if (missing.length > 0) {
        const message = `step ${index + 1}: unknown variable(s) ${missing.join(', ')}`
        push(failedStep(index, step, message, item.index))
        stop ??= { reason: 'error', message }
        return
      }

      opts.onEvent?.({
        type: 'step-start',
        index,
        kind: step.kind,
        ...(item.index !== undefined ? { iteration: item.index } : {}),
      })
      const started = Date.now()
      let result: StepResult
      try {
        result = await withTimeout(
          lane(interpolated.value as MacroStep, {
            stepIndex: index,
            dryRun,
            budget,
            ...(opts.signal ? { signal: opts.signal } : {}),
          }),
          step.timeoutMs ?? opts.defaultStepTimeoutMs ?? 60_000,
          opts.signal,
        )
      } catch (error) {
        result = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      const stepReport: MacroStepReport = {
        index,
        ...(step.id ? { id: step.id } : {}),
        kind: step.kind,
        ok: result.ok,
        changed: result.changed ?? 0,
        ...(result.summary ? { summary: result.summary } : {}),
        ...(result.error ? { error: result.error } : {}),
        durationMs: Date.now() - started,
        ...(item.index !== undefined ? { iteration: item.index } : {}),
      }
      push(stepReport)
      if (step.id) outputs[step.id] = { ...result }
      opts.onEvent?.({ type: 'step-end', report: stepReport })

      if (!result.ok && (step.onError ?? 'stop') === 'stop') {
        stop ??= { reason: 'error', message: result.error ?? `step ${index + 1} failed` }
        return
      }
    }
  }

  for (let start = 0; start < items.length; start += maxParallel) {
    if (stop) break
    const batch: Array<Promise<void>> = []
    for (let offset = 0; offset < maxParallel && start + offset < items.length; offset += 1) {
      batch.push(runItem(start + offset))
    }
    await Promise.all(batch)
  }

  for (const itemReports of perItemReports) {
    for (const stepReport of itemReports) report.steps.push(stepReport)
  }
  report.changed = report.steps.reduce((total, step) => total + step.changed, 0)
  const failedIterations = [
    ...new Set(
      report.steps
        .filter((step) => !step.ok && !step.skipped && step.iteration !== undefined)
        .map((step) => step.iteration as number),
    ),
  ].sort((a, b) => a - b)
  if (failedIterations.length > 0) report.failedIterations = failedIterations
  if (stop) report.stop = stop

  report.ok = !report.steps.some((step) => !step.ok && !step.skipped)
  return finish(report, opts)
}

function finish(report: MacroRunReport, opts: MacroRunOptions): MacroRunReport {
  report.ok = report.ok && report.stop === undefined
  void opts
  return report
}

function failedStep(
  index: number,
  step: MacroStep,
  error: string,
  iteration?: number,
): MacroStepReport {
  return {
    index,
    ...(step.id ? { id: step.id } : {}),
    kind: step.kind,
    ok: false,
    changed: 0,
    error,
    durationMs: 0,
    ...(iteration !== undefined ? { iteration } : {}),
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function Authored(items: readonly unknown[] | undefined): items is readonly unknown[] {
  return Array.isArray(items)
}

function withTimeout<T>(
  value: T | Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(`timed out after ${timeoutMs} ms`))
    }, timeoutMs)
    const onAbort = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error('cancelled'))
    }
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer)
        reject(new Error('cancelled'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    Promise.resolve(value)
      .then((result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(result)
      })
      .catch((error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      })
  })
}
