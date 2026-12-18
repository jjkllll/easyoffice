/**
 * Encoding, format conversion and size-targeted compression.
 *
 * The browser's own encoder is the whole format layer: `canvas.toBlob` writes
 * PNG (lossless), JPEG and WebP (quality parameter = compression). No image
 * library ships with the app for this.
 */
import { fitLongEdge, type Size } from './document'
import { buildImagePdf } from './pdf'

export type ExportFormat = 'png' | 'jpeg' | 'webp' | 'pdf'

export const EXPORT_FORMATS: readonly ExportFormat[] = ['jpeg', 'png', 'webp', 'pdf']

/** MIME type for a format; also what `toBlob` needs. */
export function mimeFor(format: ExportFormat): string {
  if (format === 'pdf') return 'application/pdf'
  return `image/${format === 'jpeg' ? 'jpeg' : format}`
}

/** File extension for a format (JPEG writes `.jpg`). */
export function extensionFor(format: ExportFormat): string {
  if (format === 'pdf') return 'pdf'
  return format === 'jpeg' ? 'jpg' : format
}

/** Lossy formats have no alpha; PNG does. */
export function isLossy(format: ExportFormat): boolean {
  return format !== 'png'
}

export interface EncodeOptions {
  format: ExportFormat
  /** 0.1–1, ignored for PNG */
  quality?: number
  /** flatten onto this colour first when the format cannot carry alpha */
  background?: string
  /** longest side cap; undefined keeps the current size */
  maxSide?: number
}

/** Resize to the long-edge cap, flatten if needed, then encode. */
export async function encodeCanvas(
  canvas: HTMLCanvasElement,
  options: EncodeOptions,
): Promise<Blob> {
  const size: Size = { width: canvas.width, height: canvas.height }
  const target = options.maxSide ? fitLongEdge(size, options.maxSide) : size
  const scaled =
    target.width === size.width && target.height === size.height
      ? null
      : (() => {
          const next = document.createElement('canvas')
          next.width = target.width
          next.height = target.height
          const ctx = next.getContext('2d')
          if (!ctx) throw new Error('the canvas has no 2D context')
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(canvas, 0, 0, target.width, target.height)
          return next
        })()

  const source = scaled ?? canvas
  let flattened = source
  if (isLossy(options.format)) {
    // A JPEG has no alpha channel: without this, transparent areas come out black.
    const painted = document.createElement('canvas')
    painted.width = source.width
    painted.height = source.height
    const ctx = painted.getContext('2d')
    if (!ctx) throw new Error('the canvas has no 2D context')
    ctx.fillStyle = options.background ?? '#ffffff'
    ctx.fillRect(0, 0, painted.width, painted.height)
    ctx.drawImage(source, 0, 0)
    flattened = painted
  }

  if (options.format === 'pdf') {
    const jpeg = await new Promise<Blob | null>((resolve) =>
      flattened.toBlob(resolve, 'image/jpeg', options.quality ?? 0.9),
    )
    if (!jpeg) throw new Error('the browser could not encode this image')
    return buildImagePdf(new Uint8Array(await jpeg.arrayBuffer()), flattened.width, flattened.height)
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    flattened.toBlob(resolve, mimeFor(options.format), options.quality ?? 0.9),
  )
  if (!blob) throw new Error('the browser could not encode this image')
  return blob
}

export interface TargetResult {
  blob: Blob
  quality: number
  /** true when even the lowest quality stays above the target */
  overTarget: boolean
}

/**
 * Find the highest quality whose output fits `targetBytes`.
 * Binary search over the quality range: 8 probes is under 1% of the range.
 */
export async function encodeToTargetSize(
  canvas: HTMLCanvasElement,
  options: EncodeOptions,
  targetBytes: number,
  encode: (canvas: HTMLCanvasElement, options: EncodeOptions) => Promise<Blob> = encodeCanvas,
): Promise<TargetResult> {
  const low = 0.2
  const high = 0.98
  if (!isLossy(options.format)) {
    // PNG ignores quality: the only lever is the size cap, so report it as-is.
    const blob = await encode(canvas, options)
    return { blob, quality: 1, overTarget: blob.size > targetBytes }
  }

  let bestLow = low
  let bestHigh = high
  let best = await encode(canvas, { ...options, quality: low })
  let bestQuality = low
  let overTarget = best.size > targetBytes

  if (best.size > targetBytes) {
    // even the floor is too big; caller decides whether to shrink the image
    return { blob: best, quality: low, overTarget: true }
  }

  for (let probe = 0; probe < 8; probe++) {
    const quality = (bestLow + bestHigh) / 2
    const blob = await encode(canvas, { ...options, quality })
    if (blob.size <= targetBytes) {
      bestLow = quality
      best = blob
      bestQuality = quality
      overTarget = false
    } else {
      bestHigh = quality
    }
    if (bestHigh - bestLow < 0.01) break
  }
  return { blob: best, quality: bestQuality, overTarget }
}

/** Default quality for a format: JPEG 0.9, WebP 0.82 (smaller at equal look). */
export function defaultQuality(format: ExportFormat): number {
  if (format === 'png') return 1
  return format === 'webp' ? 0.82 : 0.9
}

/** `photo.jpg` + webp -> `photo.webp` */
export function suggestName(name: string, format: ExportFormat): string {
  const stem = name.replace(/\.[^./\\]+$/, '')
  return `${stem}.${extensionFor(format)}`
}
