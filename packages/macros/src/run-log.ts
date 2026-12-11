import type { MacroDoc } from './types'
import type { MacroRunReport } from './runner'

/** One compact, append-only record per macro run (ndjson line). */
export interface MacroRunLogEntry {
  /** ISO timestamp, filled by the host */
  ts?: string
  app: string
  macroId: string
  version?: number
  ok: boolean
  changed: number
  durationMs: number
  stop?: string
  steps: Array<{ index: number; kind: string; ok: boolean; durationMs: number; error?: string }>
}

/**
 * Reduce a run report to the line the main process appends. Bounded on purpose:
 * a 500-file batch must not append 500 error strings, so only failing steps keep
 * their message (first 200 chars).
 */
export function summarizeRun(
  macro: MacroDoc,
  report: MacroRunReport,
  durationMs: number,
): MacroRunLogEntry {
  const steps = report.steps.slice(0, 200).map((step) => ({
    index: step.index,
    kind: step.kind,
    ok: step.ok && !step.skipped,
    durationMs: step.durationMs,
    ...(step.error ? { error: step.error.slice(0, 200) } : {}),
  }))
  return {
    app: macro.app,
    macroId: macro.id,
    version: macro.version,
    ok: report.ok,
    changed: report.changed,
    durationMs: Math.max(0, Math.round(durationMs)),
    ...(report.stop ? { stop: report.stop.reason } : {}),
    steps,
  }
}
