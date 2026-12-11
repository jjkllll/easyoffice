import { describe, expect, it } from 'vitest'
import { removeBackground } from '@easyoffice/ui/cutout'

/**
 * The eyedropper path: the picked colour is handed to the same background
 * remover as an explicit representative, so a solid green screen behind the
 * subject disappears instead of whatever happens to sit in the corners.
 */
function solid(width: number, height: number, rgb: [number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[0]
    data[i * 4 + 1] = rgb[1]
    data[i * 4 + 2] = rgb[2]
    data[i * 4 + 3] = 255
  }
  return { data, width, height }
}

describe('background removal by a picked colour', () => {
  it('removes the picked colour even when the corners are something else', () => {
    const img = solid(20, 20, [10, 200, 60])
    // paint a red frame: the auto sampler would pick this up, the picked colour must win
    for (let x = 0; x < 20; x++) {
      for (const y of [0, 19]) {
        const i = (y * 20 + x) * 4
        img.data[i] = 200
        img.data[i + 1] = 30
        img.data[i + 2] = 30
      }
    }
    const byColor = removeBackground(img, 20, [[10, 200, 60]])
    const alpha = (x: number, y: number): number => byColor.data[(y * 20 + x) * 4 + 3] as number
    // the middle is transparent now; the red frame is not
    expect(alpha(10, 10)).toBe(0)
    expect(alpha(10, 0)).toBe(255)
  })

  it('leaves the picture alone when the picked colour is elsewhere', () => {
    const img = solid(10, 10, [10, 200, 60])
    const result = removeBackground(img, 5, [[250, 250, 250]])
    expect(result.removedCount).toBe(0)
    expect(result.data[3]).toBe(255)
  })
})
