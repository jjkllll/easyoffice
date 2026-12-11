/**
 * The crop frame that is dragged directly on the picture: painting it, deciding
 * which handle a press grabs, and resizing it.
 *
 * Everything here works in document pixels; the overlay canvas is the preview
 * size, so the painter scales on the way out. Lifted out of the app so the
 * geometry can be tested without a browser.
 */
import { MIN_CROP_SIDE, applyRatio, clampCrop, type Rect, type Size } from './document'

export type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move' | 'new'

/** hit radius in screen pixels */
const HIT = 8

export const CROP_CURSOR: Record<CropHandle, string> = {
  nw: 'nw-resize',
  n: 'n-resize',
  ne: 'ne-resize',
  e: 'e-resize',
  se: 'se-resize',
  s: 's-resize',
  sw: 'sw-resize',
  w: 'w-resize',
  move: 'move',
  new: 'crosshair',
}

/** which handle a press at `point` (document px) grabs */
export function pickCropHandle(
  box: Rect | null,
  point: { x: number; y: number },
  docSize: Size,
  processed: { width: number; height: number } | null,
): CropHandle {
  if (!box || !processed) return 'new'
  // the hit radius is a screen distance, so it is bigger in document px when the
  // preview is scaled down
  const scale = Math.max(1e-6, processed.width / Math.max(1, docSize.width))
  const slack = HIT / scale
  const left = box.x
  const right = box.x + box.width
  const top = box.y
  const bottom = box.y + box.height
  const onLeft = Math.abs(point.x - left) <= slack
  const onRight = Math.abs(point.x - right) <= slack
  const onTop = Math.abs(point.y - top) <= slack
  const onBottom = Math.abs(point.y - bottom) <= slack
  if (onLeft && onTop) return 'nw'
  if (onRight && onTop) return 'ne'
  if (onLeft && onBottom) return 'sw'
  if (onRight && onBottom) return 'se'
  if (onLeft) return 'w'
  if (onRight) return 'e'
  if (onTop) return 'n'
  if (onBottom) return 's'
  if (point.x > left && point.x < right && point.y > top && point.y < bottom) return 'move'
  return 'new'
}

/** the frame after dragging `handle` by (dx, dy) from `start` */
export function resizeCrop(
  handle: CropHandle,
  start: Rect,
  dx: number,
  dy: number,
  docSize: Size,
  ratio: number | null,
): Rect {
  if (handle === 'move' || handle === 'new') {
    return clampCrop(docSize, { x: start.x + dx, y: start.y + dy, width: start.width, height: start.height })
  }
  let left = start.x
  let top = start.y
  let right = start.x + start.width
  let bottom = start.y + start.height
  if (handle.includes('w')) left = Math.min(right - MIN_CROP_SIDE, left + dx)
  if (handle.includes('e')) right = Math.max(left + MIN_CROP_SIDE, right + dx)
  if (handle.includes('n')) top = Math.min(bottom - MIN_CROP_SIDE, top + dy)
  if (handle.includes('s')) bottom = Math.max(top + MIN_CROP_SIDE, bottom + dy)
  let next: Rect = { x: left, y: top, width: right - left, height: bottom - top }
  if (ratio) {
    // keep the ratio anchored on the side opposite the dragged handle
    const fitted = applyRatio(next, ratio, docSize)
    next =
      handle.includes('n') && !handle.includes('s')
        ? { ...fitted, y: bottom - fitted.height }
        : fitted
  }
  return clampCrop(docSize, next)
}

/**
 * Paint the crop chrome onto the overlay: everything outside the frame dimmed,
 * a bright frame, and the eight handles. Coordinates are scaled from document
 * pixels to the overlay's own pixels.
 */
export function paintCropBox(
  ctx: CanvasRenderingContext2D,
  canvas: { width: number; height: number },
  box: Rect,
  processed: { width: number; height: number } | null,
  docSize: Size,
): void {
  const sx = canvas.width / Math.max(1, processed?.width ?? docSize.width)
  const sy = canvas.height / Math.max(1, processed?.height ?? docSize.height)
  const x = box.x * sx
  const y = box.y * sy
  const w = box.width * sx
  const h = box.height * sy
  // the dimmed outside: four bands around the frame, so the picture inside stays
  // exactly as bright as it will be after the crop
  ctx.save()
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
  ctx.fillRect(0, 0, canvas.width, Math.max(0, y))
  ctx.fillRect(0, y + h, canvas.width, Math.max(0, canvas.height - (y + h)))
  ctx.fillRect(0, y, Math.max(0, x), h)
  ctx.fillRect(x + w, y, Math.max(0, canvas.width - (x + w)), h)
  // the frame
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 1.5
  ctx.strokeRect(x + 0.75, y + 0.75, Math.max(0, w - 1.5), Math.max(0, h - 1.5))
  // thirds, Word-style
  ctx.globalAlpha = 0.35
  ctx.beginPath()
  for (let i = 1; i < 3; i++) {
    ctx.moveTo(x + (w * i) / 3, y)
    ctx.lineTo(x + (w * i) / 3, y + h)
    ctx.moveTo(x, y + (h * i) / 3)
    ctx.lineTo(x + w, y + (h * i) / 3)
  }
  ctx.stroke()
  ctx.globalAlpha = 1
  // handles
  const size = 9
  for (const [hx, hy] of [
    [x, y],
    [x + w / 2, y],
    [x + w, y],
    [x + w, y + h / 2],
    [x + w, y + h],
    [x + w / 2, y + h],
    [x, y + h],
    [x, y + h / 2],
  ] as const) {
    ctx.beginPath()
    ctx.rect(hx - size / 2, hy - size / 2, size, size)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.strokeStyle = '#1f6feb'
    ctx.lineWidth = 1.5
    ctx.stroke()
  }
  ctx.restore()
}
