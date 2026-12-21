/** Pure picture-size geometry and output rules, shared with the 图片尺寸 section and tests. */
import type { Op, Size } from './document'
import type { ExportFormat } from './export'

export type QuarterTurn = 0 | 1 | 2 | 3

export interface ImageSizeResult {
  width: number
  height: number
  /** clockwise quarter turns applied before the final resize */
  turn: QuarterTurn
  format: ExportFormat
  quality: number
}

/** Dimensions after a quarter-turn rotation (odd turns swap the axes). */
export function baseSizeAfterTurn(size: Size, turn: QuarterTurn): Size {
  return turn % 2 === 1 ? { width: size.height, height: size.width } : { ...size }
}

/** Scale the rotated base size by a percentage (5%–400%), rounding to whole pixels. */
export function scaledSize(base: Size, percent: number): Size {
  const ratio = Math.max(5, Math.min(400, percent)) / 100
  return {
    width: Math.max(1, Math.round(base.width * ratio)),
    height: Math.max(1, Math.round(base.height * ratio)),
  }
}

/** Locked-ratio companion dimensions. */
export function heightForWidth(base: Size, width: number): number {
  return Math.max(1, Math.round((width * base.height) / Math.max(1, base.width)))
}

export function widthForHeight(base: Size, height: number): number {
  return Math.max(1, Math.round((height * base.width) / Math.max(1, base.height)))
}

/** The ops that turn the open document into the dialog's final form. */
export function sizeOpsForResult(
  result: Pick<ImageSizeResult, 'width' | 'height' | 'turn'>,
): Op[] {
  const ops: Op[] = []
  if (result.turn !== 0) ops.push({ kind: 'rotate', turns: result.turn as 1 | 2 | 3 })
  ops.push({
    kind: 'resize',
    width: Math.max(1, Math.round(result.width)),
    height: Math.max(1, Math.round(result.height)),
  })
  return ops
}

/** Guess the initial output format from the open file name. */
export function formatFromFileName(name: string | undefined, fallback: ExportFormat): ExportFormat {
  const ext = name?.split('.').pop()?.toLowerCase()
  if (ext === 'png') return 'png'
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg'
  if (ext === 'webp') return 'webp'
  if (ext === 'pdf') return 'pdf'
  return fallback
}