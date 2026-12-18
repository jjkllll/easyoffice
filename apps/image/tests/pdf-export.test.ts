import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { buildImagePdf } from '../src/renderer/src/pdf'
import {
  EXPORT_FORMATS,
  defaultQuality,
  extensionFor,
  isLossy,
  suggestName,
} from '../src/renderer/src/export'

describe('image PDF export', () => {
  it('adds pdf to the export formats and names files correctly', () => {
    expect(EXPORT_FORMATS).toContain('pdf')
    expect(extensionFor('pdf')).toBe('pdf')
    expect(suggestName('photo.png', 'pdf')).toBe('photo.pdf')
    expect(defaultQuality('pdf')).toBe(0.9)
    expect(isLossy('pdf')).toBe(true)
  })

  it('builds a valid single-page PDF fitted to the image at 96 DPI', async () => {
    const jpeg = new Uint8Array(readFileSync(resolve(__dirname, '../../../e2e/assets/camera-exif.jpg')))
    const blob = buildImagePdf(jpeg, 640, 480)
    expect(blob.type).toBe('application/pdf')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(new TextDecoder().decode(bytes.slice(0, 8))).toBe('%PDF-1.4')
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBe(1)
    const page = pdf.getPage(0)
    expect(page.getWidth()).toBeCloseTo(480, 1)
    expect(page.getHeight()).toBeCloseTo(360, 1)
  })
})