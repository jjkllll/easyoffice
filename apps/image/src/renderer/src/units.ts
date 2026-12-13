/**
 * Canvas sizes in the units people actually say: pixels for screen work,
 * millimetres/centimetres/inches plus a DPI for print. Everything ends up in
 * pixels — the editor has no other unit — so the conversions live here as pure
 * functions the dialog and the agent both call.
 */

export type LengthUnit = 'px' | 'mm' | 'cm' | 'in'

export const LENGTH_UNITS: readonly LengthUnit[] = ['px', 'mm', 'cm', 'in']

/** Largest canvas side we accept, in pixels: a stray extra zero must not allocate. */
export const MAX_CANVAS_SIDE = 20000

/** Points per inch is 72; a pixel at 72 DPI is one point. */
export const DEFAULT_DPI = 72
export const MAX_DPI = 1200

const PER_INCH: Record<Exclude<LengthUnit, 'px'>, number> = {
  mm: 25.4,
  cm: 2.54,
  in: 1,
}

/** A length in `unit` as whole pixels. px ignores DPI. */
export function toPixels(value: number, unit: LengthUnit, dpi: number = DEFAULT_DPI): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  const rate = Number.isFinite(dpi) && dpi > 0 ? Math.min(dpi, MAX_DPI) : DEFAULT_DPI
  const pixels = unit === 'px' ? value : (value / PER_INCH[unit]) * rate
  return Math.max(1, Math.round(pixels))
}

/** Pixels back into `unit`, for the dialog showing what a size means. */
export function fromPixels(pixels: number, unit: LengthUnit, dpi: number = DEFAULT_DPI): number {
  if (!Number.isFinite(pixels) || pixels <= 0) return 0
  const rate = Number.isFinite(dpi) && dpi > 0 ? Math.min(dpi, MAX_DPI) : DEFAULT_DPI
  if (unit === 'px') return Math.round(pixels)
  const value = (pixels / rate) * PER_INCH[unit]
  // one decimal for mm/cm (0.1 mm is below what anyone types), three for
  // inches: a rounded px size then reads back as the length it came from
  const factor = unit === 'in' ? 1000 : 10
  return Math.round(value * factor) / factor
}

export interface CanvasPreset {
  label: string
  width: number
  height: number
  unit: LengthUnit
}

/** The sizes a person most often starts from, per unit. */
export const CANVAS_PRESETS: readonly CanvasPreset[] = [
  { label: '1920 × 1080', width: 1920, height: 1080, unit: 'px' },
  { label: '1080 × 1080', width: 1080, height: 1080, unit: 'px' },
  { label: '1200 × 1600', width: 1200, height: 1600, unit: 'px' },
  { label: 'A4 210 × 297 mm', width: 210, height: 297, unit: 'mm' },
  { label: 'A5 148 × 210 mm', width: 148, height: 210, unit: 'mm' },
  { label: 'Letter 8.5 × 11 in', width: 8.5, height: 11, unit: 'in' },
]

export function presetsFor(unit: LengthUnit): readonly CanvasPreset[] {
  return CANVAS_PRESETS.filter((preset) => preset.unit === unit)
}

export interface CanvasSizeInput {
  width: number
  height: number
  unit: LengthUnit
  dpi: number
}

/** Pixels for the dialog's input, or the reason it cannot be used. */
export function resolveCanvasSize(
  input: CanvasSizeInput,
): { ok: true; width: number; height: number } | { ok: false; error: string } {
  const width = toPixels(input.width, input.unit, input.dpi)
  const height = toPixels(input.height, input.unit, input.dpi)
  if (width <= 0 || height <= 0) return { ok: false, error: '宽和高都要大于 0' }
  if (width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE) {
    return { ok: false, error: `单边不能超过 ${MAX_CANVAS_SIDE} 像素` }
  }
  return { ok: true, width, height }
}

/** The canvas a new document starts from: transparent, or filled with one colour. */
export function blankCanvas(
  width: number,
  height: number,
  background: string,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d')
  // '' means transparent: leaving the canvas untouched keeps it fully clear
  if (ctx && background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  return canvas
}
