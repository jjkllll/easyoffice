/**
 * Automatic preservation of graphics on an image→docx conversion: take the
 * page render handed to the OCR engine, whiten the recognized text line boxes,
 * and keep the remaining pixels as a behind-text page underlay. Photos, charts,
 * signatures, table rules and shading then stay at their original positions
 * behind the recovered, editable text — no extra OCR/model is needed.
 */
import type { OcrEngine, OcrLine, PageRender } from '../../../../packages/pdf2docx/src'

/** same drop threshold pdf2docx applies before synthesizing text chars */
const OCR_LINE_MIN_CONFIDENCE = 0.3
/** remaining non-paper share needed for a useful underlay (text-only pages stay clean) */
// ponytail: heuristic gate; raise/lower after sample evaluation if a page keeps a blank white underlay or drops a faint signature
const UNDERLAY_MIN_NON_PAPER = 0.0005

export interface NativeImageHandle {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toBitmap(): Buffer
  toPNG(): Buffer
}

export interface NativeImageLike {
  createFromBuffer(buffer: Buffer): NativeImageHandle
  createFromBitmap(buffer: Buffer, options: { width: number; height: number }): NativeImageHandle
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * Paint every recognized line box white on a premultiplied BGRA bitmap (mutates
 * the buffer) and return the sampled share of pixels that are still non-paper.
 * Coordinates are 0–1 with a bottom-left origin (the OCR helper convention).
 */
export function maskTextRegions(
  bgra: Uint8Array,
  width: number,
  height: number,
  lines: readonly OcrLine[],
): number {
  if (bgra.length < width * height * 4) throw new Error('bitmap buffer is smaller than width*height*4')
  for (const line of lines) {
    if (line.confidence < OCR_LINE_MIN_CONFIDENCE || line.text.trim() === '') continue
    const b = line.box
    const x0 = Math.min(b.x0, b.x1)
    const x1 = Math.max(b.x0, b.x1)
    const y0 = Math.min(b.y0, b.y1)
    const y1 = Math.max(b.y0, b.y1)
    if (!(x1 > x0 && y1 > y0)) continue
    const padX = Math.max(2, Math.ceil((x1 - x0) * width * 0.02))
    const padY = Math.max(2, Math.ceil((y1 - y0) * height * 0.12))
    const left = clamp(Math.floor(x0 * width) - padX, 0, width)
    const right = clamp(Math.ceil(x1 * width) + padX, 0, width)
    const top = clamp(Math.floor((1 - y1) * height) - padY, 0, height)
    const bottom = clamp(Math.ceil((1 - y0) * height) + padY, 0, height)
    for (let y = top; y < bottom; y++) {
      const rowStart = (y * width + left) * 4
      const rowEnd = (y * width + right) * 4
      if (rowEnd > rowStart) bgra.fill(255, rowStart, rowEnd)
    }
  }
  // sample a bounded grid (≤ ~128×128) so huge scans do not scan every pixel
  const stepX = Math.max(1, Math.floor(width / 128))
  const stepY = Math.max(1, Math.floor(height / 128))
  let sampled = 0
  let nonPaper = 0
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const i = (y * width + x) * 4
      const b = bgra[i]!
      const g = bgra[i + 1]!
      const r = bgra[i + 2]!
      sampled++
      if (r < 238 || g < 238 || b < 238) nonPaper++
    }
  }
  return nonPaper / Math.max(1, sampled)
}

/** Build the masked page underlay, or undefined when the page has no graphics left */
export function buildGraphicsUnderlay(
  native: NativeImageLike,
  png: Uint8Array,
  lines: readonly OcrLine[],
): PageRender | undefined {
  const image = native.createFromBuffer(Buffer.from(png))
  if (image.isEmpty()) return undefined
  const { width, height } = image.getSize()
  if (width < 1 || height < 1) return undefined
  const bgra = Buffer.from(image.toBitmap())
  if (bgra.length < width * height * 4) return undefined
  const kept = lines.filter((l) => l.confidence >= OCR_LINE_MIN_CONFIDENCE && l.text.trim() !== '')
  if (kept.length === 0) return undefined
  const nonPaper = maskTextRegions(bgra, width, height, kept)
  if (nonPaper < UNDERLAY_MIN_NON_PAPER) return undefined
  const out = native.createFromBitmap(bgra, { width, height })
  if (out.isEmpty()) return undefined
  const pngData = out.toPNG()
  return {
    data: new Uint8Array(pngData.buffer, pngData.byteOffset, pngData.byteLength),
    mime: 'image/png',
    pixelWidth: width,
    pixelHeight: height,
  }
}

/** Wrap an OCR engine so its recognition carries a text-erased graphics underlay */
export function createUnderlayOcrEngine(base: OcrEngine, native: NativeImageLike): OcrEngine {
  return (png, page) => {
    const recognition = base(png, page)
    if (!recognition) return recognition
    try {
      const underlay = buildGraphicsUnderlay(native, png, recognition.lines)
      return underlay ? { ...recognition, underlay } : recognition
    } catch {
      // underlay is an enhancement: an image API hiccup must not lose the OCR text
      return recognition
    }
  }
}