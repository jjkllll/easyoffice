import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { convertPdfToDocx } from '../src'
import { buildImagePdfBytes } from '../src/image-pdf'
import { loadPdfium } from './helpers/wasm'

describe('buildImagePdfBytes', () => {
  it('writes a single-page PDF 1.4 with one DCTDecode image filling the page', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])
    const pdf = buildImagePdfBytes(jpeg, 640, 480)
    const text = new TextDecoder().decode(pdf)
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text).toContain('/Filter /DCTDecode')
    expect(text).toContain('/Width 640 /Height 480')
    // 640 px at 96 DPI = 480 pt; 480 px = 360 pt
    expect(text).toContain('/MediaBox [0 0 480 360]')
    expect(text).toContain('startxref')
    expect(pdf.length).toBeGreaterThan(jpeg.length)
  })

  it('rejects invalid dimensions', () => {
    expect(() => buildImagePdfBytes(new Uint8Array(1), 0, 10)).toThrow()
    expect(() => buildImagePdfBytes(new Uint8Array(1), Number.NaN, 10)).toThrow()
  })

  it('is parsed by the real PDFium pipeline as one image page', async () => {
    const jpeg = new Uint8Array(
      readFileSync(fileURLToPath(new URL('../../../e2e/assets/camera-exif.jpg', import.meta.url))),
    )
    const pdf = buildImagePdfBytes(jpeg, 640, 480)
    const pdfium = await loadPdfium()
    const result = await convertPdfToDocx(pdf, { pdfium })
    expect(result.pages).toBe(1)
    expect(result.pageResults).toHaveLength(1)
    expect(['scanned', 'degraded']).toContain(result.pageResults[0]!.status)
  })
})