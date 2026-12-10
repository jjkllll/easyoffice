/**
 * The signature pad's geometry: trimming a drawn signature to its ink, and
 * scaling the strokes so a signature drawn in a small pad lands on the picture
 * at a sane width.
 *
 * Both functions are pure — the pad draws, these decide what to keep.
 */
import type { MarkPoint, Stroke } from './mark'

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface InkImage {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** The box around everything that is not transparent, or null when nothing was drawn. */
export function trimBounds(image: InkImage, alphaThreshold = 8, padding = 4): Bounds | null {
  const { data, width, height } = image
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3] ?? 0
      if (alpha <= alphaThreshold) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
  if (right < left || bottom < top) return null
  return {
    x: Math.max(0, left - padding),
    y: Math.max(0, top - padding),
    width: Math.min(width, right - left + 1 + padding * 2),
    height: Math.min(height, bottom - top + 1 + padding * 2),
  }
}

/**
 * Move and scale `strokes` from the pad's coordinates into the picture: the
 * signature's box becomes `targetWidth` wide, centred at `centre`.
 */
export function placeSignature(
  strokes: readonly Stroke[],
  box: Bounds,
  centre: MarkPoint,
  targetWidth: number,
): Stroke[] {
  if (box.width <= 0) return []
  const scale = targetWidth / box.width
  return strokes.map((stroke) => ({
    ...stroke,
    size: stroke.size * scale,
    points: stroke.points.map((point) => ({
      x: centre.x + (point.x - (box.x + box.width / 2)) * scale,
      y: centre.y + (point.y - (box.y + box.height / 2)) * scale,
    })),
  }))
}
