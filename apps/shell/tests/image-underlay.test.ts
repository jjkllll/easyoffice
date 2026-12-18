import { describe, expect, it } from 'vitest'
import type { OcrLine } from '../../../packages/pdf2docx/src'
import {
  buildGraphicsUnderlay,
  createUnderlayOcrEngine,
  maskTextRegions,
  type NativeImageLike,
} from '../src/main/image-underlay'

const W = 100
const H = 50
const bgraIndex = (x: number, y: number): number => (y * W + x) * 4

/** a white page with a dark text block (10..30 x 10..20) and a colored graphic (60..90 x 25..45) */
function samplePage(): Buffer {
  const buf = Buffer.alloc(W * H * 4, 255)
  for (let y = 10; y < 20; y++)
    for (let x = 10; x < 30; x++) {
      const i = bgraIndex(x, y)
      buf[i] = 0
      buf[i + 1] = 0
      buf[i + 2] = 0
    }
  for (let y = 25; y < 45; y++)
    for (let x = 60; x < 90; x++) {
      const i = bgraIndex(x, y)
      buf[i] = 80
      buf[i + 1] = 120
      buf[i + 2] = 200
    }
  return buf
}

const TEXT_LINE: OcrLine = {
  text: 'Hello',
  confidence: 0.95,
  // normalized, origin bottom-left: pixel rect 10..30 x 10..20 (top-left origin)
  box: { x0: 0.1, y0: 1 - 20 / H, x1: 0.3, y1: 1 - 10 / H },
}

function fakeNative(bgra: Buffer): NativeImageLike {
  return {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: W, height: H }),
      toBitmap: () => Buffer.from(bgra),
      toPNG: () => Buffer.alloc(0),
    }),
    createFromBitmap: (buf) => ({
      isEmpty: () => false,
      getSize: () => ({ width: W, height: H }),
      toBitmap: () => Buffer.from(buf),
      toPNG: () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    }),
  }
}

describe('image OCR graphics underlay', () => {
  it('whitens recognized text pixels and keeps the rest of the page intact', () => {
    const page = samplePage()
    maskTextRegions(page, W, H, [TEXT_LINE])
    // text block painted white
    expect(page[bgraIndex(20, 15)]).toBe(255)
    expect(page[bgraIndex(20, 15) + 1]).toBe(255)
    expect(page[bgraIndex(20, 15) + 2]).toBe(255)
    // graphic region untouched
    expect(page[bgraIndex(70, 30)]).toBe(80)
    expect(page[bgraIndex(70, 30) + 1]).toBe(120)
    expect(page[bgraIndex(70, 30) + 2]).toBe(200)
  })

  it('derives an underlay only when non-paper graphics remain', () => {
    const withArt = buildGraphicsUnderlay(fakeNative(samplePage()), new Uint8Array(), [TEXT_LINE])
    expect(withArt?.mime).toBe('image/png')
    expect(withArt?.pixelWidth).toBe(W)
    expect(withArt?.pixelHeight).toBe(H)
    expect(buildGraphicsUnderlay(fakeNative(Buffer.alloc(W * H * 4, 255)), new Uint8Array(), [TEXT_LINE])).toBeUndefined()
  })

  it('wraps an OCR engine with the underlay and keeps text when the image API fails', () => {
    const base = () => ({ lines: [TEXT_LINE], paperShare: 0.9 })
    const wrapped = createUnderlayOcrEngine(base, fakeNative(samplePage()))
    expect(wrapped(new Uint8Array(), { widthPt: 100, heightPt: 50 })?.underlay?.pixelWidth).toBe(W)
    const broken: NativeImageLike = {
      createFromBuffer: () => {
        throw new Error('decode failed')
      },
      createFromBitmap: () => {
        throw new Error('unused')
      },
    }
    const safe = createUnderlayOcrEngine(base, broken)
    const rec = safe(new Uint8Array(), { widthPt: 100, heightPt: 50 })
    expect(rec?.lines).toHaveLength(1)
    expect(rec?.underlay).toBeUndefined()
  })
})