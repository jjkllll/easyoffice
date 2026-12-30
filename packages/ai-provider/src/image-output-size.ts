const RATIO_RE = /^(\d+):(\d+)$/
const DEFAULT_RESOLUTION = 1024

export interface ImageDimensions {
  width: number
  height: number
}

/** Long-edge resolution (px) + aspect ratio -> concrete image dimensions (8px grid). */
export function imageDimensions(
  resolution: number | undefined,
  aspectRatio: string | undefined,
): ImageDimensions {
  const long = Math.min(8192, Math.max(256, Math.round(Number(resolution) || DEFAULT_RESOLUTION)))
  const match = aspectRatio ? RATIO_RE.exec(aspectRatio) : null
  const rw = match ? Number(match[1]) : 1
  const rh = match ? Number(match[2]) : 1
  if (!(rw > 0) || !(rh > 0)) return { width: long, height: long }
  const dim = (other: number): number =>
    Math.max(64, Math.round((long * other) / Math.max(rw, rh) / 8) * 8)
  return rw >= rh ? { width: long, height: dim(rh) } : { width: dim(rw), height: long }
}

/** WIDTHxHEIGHT string for APIs that accept explicit pixel sizes. */
export function computeImageSize(
  resolution: number | undefined,
  aspectRatio: string | undefined,
): string {
  const { width, height } = imageDimensions(resolution, aspectRatio)
  return `${width}x${height}`
}

/** Resolution tier keyword used by Gemini: 1K / 2K / 4K. */
export function imageResolutionTier(resolution: number | undefined): '1K' | '2K' | '4K' {
  const px = Number(resolution) || DEFAULT_RESOLUTION
  if (px >= 4096) return '4K'
  if (px >= 2048) return '2K'
  return '1K'
}
