import {
  createCatalog,
  runMacro,
  validateMacro,
  type MacroCatalog,
  type MacroDoc,
  type MacroRunEvent,
  type MacroRunReport,
  type MacroStep,
} from '../../../../../../packages/macros/src'
import type { ImageSkillHost } from '../ai-skill'

/**
 * The image capability provider: macro steps call the same host methods the
 * photo tools and the ribbon use, so an edit takes one undo step and every path
 * behaves identically.
 */

export const IMAGE_OPS = 'image.ops'

const USAGE = [
  'rotate {op:"rotate", degrees} — clockwise; 90/180/270 exact',
  'flip {op:"flip", axis:"horizontal"|"vertical"}',
  'autoEnhance {op:"autoEnhance"}',
  'filter {op:"filter", preset, strength?} — preset ids from the app',
  'adjust {op:"adjust", param, value} — one colour/tone slider',
  'resize {op:"resize", width, height} — resample',
  'crop {op:"crop", x, y, width, height}',
  'canvas {op:"canvas", width, height, anchor?, fill?}',
  'cutout {op:"cutout", tolerance?}',
].join('\n')

export function imageMacroCatalog(): MacroCatalog {
  return createCatalog([
    { id: IMAGE_OPS, version: 1, kind: 'imageOps', label: 'picture edits', usage: USAGE },
  ])
}

export function validateImageMacro(macro: MacroDoc): string[] {
  return validateMacro(macro, { app: 'image', catalog: imageMacroCatalog() }).map(
    (issue) => `${issue.at}: ${issue.message}`,
  )
}

export interface ImageMacroDeps {
  host: ImageSkillHost
}

export interface ImageMacroRunOptions {
  dryRun?: boolean
  signal?: AbortSignal
  inputs?: Record<string, unknown>
  onEvent?: (event: MacroRunEvent) => void
}

export async function runImageMacro(
  macro: MacroDoc,
  deps: ImageMacroDeps,
  opts: ImageMacroRunOptions = {},
): Promise<MacroRunReport> {
  const dryRun = opts.dryRun === true
  const issues = validateImageMacro(macro)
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
      imageOps: async (step, ctx) => {
        const ops = Array.isArray(step.ops) ? step.ops : []
        if (ops.length === 0) return { ok: false, error: 'imageOps step has no ops' }
        if (ctx.dryRun)
          return { ok: true, changed: 0, summary: 'dry run: picture ops not executed' }
        try {
          for (const raw of ops) await runOneOp(deps.host, raw)
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        return { ok: true, changed: ops.length }
      },
      ai: (step, _ctx) => runAiStep(step, dryRun, opts.signal),
    },
  })
}

/** Dispatch one op against the host; numbers arrive as strings from JSON macros. */
export async function runOneOp(host: ImageSkillHost, raw: unknown): Promise<void> {
  if (!raw || typeof raw !== 'object') throw new Error('image op must be an object')
  const op = raw as Record<string, unknown>
  switch (op.op) {
    case 'rotate':
      await host.rotate(Number(op.degrees))
      return
    case 'flip':
      if (op.axis !== 'horizontal' && op.axis !== 'vertical')
        throw new Error('flip axis must be horizontal or vertical')
      await host.flip(op.axis)
      return
    case 'autoEnhance':
      await host.autoEnhance()
      return
    case 'filter':
      await host.filter(String(op.preset), op.strength === undefined ? 100 : Number(op.strength))
      return
    case 'adjust':
      await host.adjust(String(op.param) as never, Number(op.value))
      return
    case 'resize':
      await host.resize(Number(op.width), Number(op.height))
      return
    case 'crop':
      await host.crop({
        x: Number(op.x),
        y: Number(op.y),
        width: Number(op.width),
        height: Number(op.height),
      })
      return
    case 'canvas':
      await host.canvas(
        Number(op.width),
        Number(op.height),
        op.anchor === 'top-left' ? 'top-left' : 'center',
        typeof op.fill === 'string' ? op.fill : '',
      )
      return
    case 'cutout':
      await host.cutout(op.tolerance === undefined ? 30 : Number(op.tolerance))
      return
    default:
      throw new Error(`unknown image op "${String(op.op)}"`)
  }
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
