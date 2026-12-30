import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/** nativeImage is Electron-only; fake it with real JPEG bytes so the image→PDF→XLSX pipeline runs in node. */
vi.mock('electron', async () => {
  const { readFileSync } = await import('node:fs')
  const jpeg = readFileSync(resolve('e2e/assets/camera-exif.jpg'))
  return {
    nativeImage: {
      createFromPath: (path: string) =>
        path.includes('missing')
          ? { isEmpty: () => true }
          : {
              isEmpty: () => false,
              getSize: () => ({ width: 640, height: 480 }),
              toJPEG: () => jpeg,
            },
    },
  }
})

import { convertImageFileToXlsxLocal } from '../src/main/pdf2docx-local'

describe('convertImageFileToXlsxLocal', () => {
  it('wraps an image into a one-page PDF and converts it to XLSX bytes', async () => {
    const result = await convertImageFileToXlsxLocal('C:/tmp/photo.jpg')
    expect(result.pages).toBe(1)
    expect(result.pageResults).toHaveLength(1)
    expect(result.xlsx.length).toBeGreaterThan(1000)
    expect(result.warnings.length).toBeGreaterThanOrEqual(0)
  })

  it('refuses an image the platform cannot decode', async () => {
    await expect(convertImageFileToXlsxLocal('C:/tmp/missing.png')).rejects.toThrow(/unreadable image/)
  })
})