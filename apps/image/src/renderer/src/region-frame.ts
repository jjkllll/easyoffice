/**
 * 选区生图 marquee: drag geometry, 64-pixel snapping (local diffusion models
 * work on 64-pixel latent tiles) and the overlay chrome.
 */
import type { Rect, Size } from './document'

export const REGION_MIN_SIDE = 64
export const REGION_MAX_SIDE = 2048
export const REGION_SNAP = 64
/** a press that travels less than this is a click, not a drag */
const MIN_DRAG_SIDE = 16

export type RegionRectReason = 'too-small' | 'too-large' | 'canvas-too-small'

/** The raw marquee between two document-pixel points, clamped to the picture. */
export function dragRegionRect(
  start: { x: number; y: number },
  end: { x: number; y: number },
  bounds: Size,
): Rect {
  const clampX = (value: number): number => Math.min(bounds.width, Math.max(0, value))
  const clampY = (value: number): number => Math.min(bounds.height, Math.max(0, value))
  const x1 = clampX(start.x)
  const y1 = clampY(start.y)
  const x2 = clampX(end.x)
  const y2 = clampY(end.y)
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  }
}

/**
 * Snap a released marquee to a size the model accepts (64-pixel multiples,
 * 64..2048) inside the picture. Too-small / too-large drags are rejected so the
 * dialog never shows a size the model cannot honour.
 */
export function finalizeRegion(
  raw: Rect,
  bounds: Size,
): { rect: Rect | null; reason: RegionRectReason | null } {
  if (bounds.width < REGION_MIN_SIDE || bounds.height < REGION_MIN_SIDE) {
    return { rect: null, reason: 'canvas-too-small' }
  }
  const width = Math.round(raw.width)
  const height = Math.round(raw.height)
  if (width < MIN_DRAG_SIDE || height < MIN_DRAG_SIDE) {
    return { rect: null, reason: 'too-small' }
  }
  if (width > REGION_MAX_SIDE || height > REGION_MAX_SIDE) {
    return { rect: null, reason: 'too-large' }
  }
  const snap = (value: number): number =>
    Math.min(
      REGION_MAX_SIDE,
      Math.max(REGION_MIN_SIDE, Math.round(value / REGION_SNAP) * REGION_SNAP),
    )
  const maxWidth = Math.floor(bounds.width / REGION_SNAP) * REGION_SNAP
  const maxHeight = Math.floor(bounds.height / REGION_SNAP) * REGION_SNAP
  const snappedWidth = Math.min(snap(width), maxWidth)
  const snappedHeight = Math.min(snap(height), maxHeight)
  const x = Math.min(Math.max(0, Math.round(raw.x)), bounds.width - snappedWidth)
  const y = Math.min(Math.max(0, Math.round(raw.y)), bounds.height - snappedHeight)
  return { rect: { x, y, width: snappedWidth, height: snappedHeight }, reason: null }
}

/** Overlay chrome colours; canvas paint, so raw values live here like crop-frame. */
const REGION_CHROME = {
  light: {
    veil: 'rgba(15, 23, 42, 0.25)',
    edge: 'rgba(255, 255, 255, 0.95)',
    dash: '#1f6feb',
  },
  dark: {
    veil: 'rgba(0, 0, 0, 0.35)',
    edge: 'rgba(255, 255, 255, 0.95)',
    dash: '#4c9aff',
  },
} as const

/** Paint the marquee on the overlay canvas: dimmed outside, dashed frame. */
export function paintRegionBox(
  ctx: CanvasRenderingContext2D,
  canvas: { width: number; height: number },
  rect: Rect,
  docSize: Size,
): void {
  const theme =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-theme') === 'dark'
      ? 'dark'
      : 'light'
  const colors = REGION_CHROME[theme]
  const sx = canvas.width / Math.max(1, docSize.width)
  const sy = canvas.height / Math.max(1, docSize.height)
  const x = rect.x * sx
  const y = rect.y * sy
  const w = rect.width * sx
  const h = rect.height * sy
  ctx.save()
  ctx.fillStyle = colors.veil
  ctx.fillRect(0, 0, canvas.width, Math.max(0, y))
  ctx.fillRect(0, y + h, canvas.width, Math.max(0, canvas.height - (y + h)))
  ctx.fillRect(0, y, Math.max(0, x), h)
  ctx.fillRect(x + w, y, Math.max(0, canvas.width - (x + w)), h)
  ctx.lineWidth = 2
  ctx.strokeStyle = colors.edge
  ctx.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2))
  ctx.setLineDash([6, 4])
  ctx.lineWidth = 1.2
  ctx.strokeStyle = colors.dash
  ctx.strokeRect(x + 0.6, y + 0.6, Math.max(0, w - 1.2), Math.max(0, h - 1.2))
  ctx.restore()
}
