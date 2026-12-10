/**
 * The document model: the source image plus an ordered stack of operations.
 *
 * Edits are non-destructive — an op only records what to do, so a slider can be
 * re-dragged and undo costs a list of parameters rather than a bitmap. Rendering
 * (`render.ts`) replays the stack; nothing here touches the DOM, so the geometry
 * rules are unit-testable in Node.
 */

import type { AdjustParams } from './adjust'
import type { Stroke } from './mark'

export interface Size {
  width: number
  height: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type Op =
  /** crop to a rectangle in the current (already transformed) pixel space */
  | { kind: 'crop'; rect: Rect }
  /** clockwise quarter turns, 1–3 */
  | { kind: 'rotate'; turns: 1 | 2 | 3 }
  | { kind: 'flip'; axis: 'horizontal' | 'vertical' }
  /** resample to an exact pixel size */
  | { kind: 'resize'; width: number; height: number }
  /** tone and colour: one op holds every slider, so re-dragging replaces it */
  | { kind: 'adjust'; params: AdjustParams }
  /** a named preset with its own strength, applied on top of the adjustments */
  | { kind: 'filter'; preset: string; strength: number }
  /** brush marks: every stroke drawn so far, on one layer above the picture */
  | { kind: 'mark'; strokes: Stroke[] }

/** Smallest crop side we accept, so a stray drag cannot produce a 0-pixel image. */
export const MIN_CROP_SIDE = 8

/** Size after a rotate/flip: quarter turns of odd count swap the axes. */
export function sizeAfterRotate(size: Size, op: Extract<Op, { kind: 'rotate' }>): Size {
  return op.turns % 2 === 1 ? { width: size.height, height: size.width } : size
}

/** Size of the document once every op in the stack has been applied. */
export function sizeAfter(source: Size, ops: readonly Op[]): Size {
  let current = { ...source }
  for (const op of ops) {
    switch (op.kind) {
      case 'crop':
        current = {
          width: Math.max(MIN_CROP_SIDE, Math.round(op.rect.width)),
          height: Math.max(MIN_CROP_SIDE, Math.round(op.rect.height)),
        }
        break
      case 'rotate':
        current = sizeAfterRotate(current, op)
        break
      case 'flip':
        break
      case 'resize':
        current = { width: op.width, height: op.height }
        break
      case 'adjust':
      case 'filter':
      case 'mark':
        break
    }
  }
  return current
}

/** Keep a crop rectangle inside `bounds` and at least MIN_CROP_SIDE on each side. */
export function clampCrop(bounds: Size, rect: Rect): Rect {
  const width = Math.min(bounds.width, Math.max(MIN_CROP_SIDE, Math.round(rect.width)))
  const height = Math.min(bounds.height, Math.max(MIN_CROP_SIDE, Math.round(rect.height)))
  const x = Math.min(Math.max(0, Math.round(rect.x)), bounds.width - width)
  const y = Math.min(Math.max(0, Math.round(rect.y)), bounds.height - height)
  return { x, y, width, height }
}

/** Apply a ratio preset inside `bounds`, centred on the current rectangle. */
export function applyRatio(rect: Rect, ratio: number | null, bounds: Size): Rect {
  if (ratio === null) return clampCrop(bounds, rect)
  const centreX = rect.x + rect.width / 2
  const centreY = rect.y + rect.height / 2
  // the largest box with this ratio that fits inside the current rectangle
  let width = rect.width
  let height = width / ratio
  if (height > rect.height) {
    height = rect.height
    width = height * ratio
  }
  return clampCrop(bounds, {
    x: centreX - width / 2,
    y: centreY - height / 2,
    width,
    height,
  })
}

/** Scale so the longest side is at most `maxSide` (never upscales). */
export function fitLongEdge(size: Size, maxSide: number): Size {
  const longest = Math.max(size.width, size.height)
  if (!maxSide || longest <= maxSide) return { ...size }
  const scale = maxSide / longest
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  }
}

/** Human label for the history panel. */
export function describeOp(op: Op): string {
  switch (op.kind) {
    case 'crop':
      return `裁剪 ${op.rect.width}×${op.rect.height}`
    case 'rotate':
      return op.turns === 2 ? '旋转 180°' : '旋转 90°'
    case 'flip':
      return op.axis === 'horizontal' ? '水平翻转' : '垂直翻转'
    case 'resize':
      return `调整大小 ${op.width}×${op.height}`
    case 'adjust':
      return '调整颜色'
    case 'filter':
      return '滤镜'
    case 'mark':
      return `标记（${op.strokes.length}）`
  }
}

/** `16384` -> `16.0 KB`; used by the status bar and the export dialog. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
