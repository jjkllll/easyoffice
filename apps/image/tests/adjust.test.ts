import { describe, expect, it } from 'vitest'
import {
  ADJUST_CONTROLS,
  NEUTRAL,
  applyAdjustments,
  autoEnhance,
  isNeutral,
  luma,
  unsharpMask,
  type PixelImage,
} from '../src/renderer/src/adjust'

/** a tiny image from a list of RGB triples (alpha filled in) */
function pixels(triples: Array<[number, number, number]>): PixelImage {
  const data = new Uint8ClampedArray(triples.length * 4)
  triples.forEach(([r, g, b], i) => {
    data[i * 4] = r
    data[i * 4 + 1] = g
    data[i * 4 + 2] = b
    data[i * 4 + 3] = 255
  })
  return { data, width: triples.length, height: 1 }
}

const at = (image: { data: Uint8ClampedArray }, index: number): [number, number, number] => [
  image.data[index * 4] as number,
  image.data[index * 4 + 1] as number,
  image.data[index * 4 + 2] as number,
]

describe('adjustments', () => {
  it('leaves the picture untouched when every control is neutral', () => {
    const source = pixels([[10, 120, 200], [250, 250, 250]])
    expect(isNeutral(NEUTRAL)).toBe(true)
    expect([...applyAdjustments(source, NEUTRAL)]).toEqual([...source.data])
  })

  it('brightens and darkens by the same amount', () => {
    const source = pixels([[100, 100, 100]])
    const brighter = applyAdjustments(source, { ...NEUTRAL, brightness: 50 })
    const darker = applyAdjustments(source, { ...NEUTRAL, brightness: -50 })
    expect(at({ data: brighter }, 0)).toEqual([130, 130, 130])
    expect(at({ data: darker }, 0)).toEqual([70, 70, 70])
  })

  it('raises contrast away from mid grey and leaves mid grey alone', () => {
    const source = pixels([[128, 128, 128], [90, 90, 90]])
    const result = applyAdjustments(source, { ...NEUTRAL, contrast: 60 })
    expect(at({ data: result }, 0)).toEqual([128, 128, 128])
    // a dark pixel gets darker; the distance from 128 grows
    expect(at({ data: result }, 1)[0] as number).toBeLessThan(90)
  })

  it('saturation moves pixels toward and away from their luma', () => {
    const source = pixels([[200, 50, 50]])
    const grey = luma(200, 50, 50)
    const less = at({ data: applyAdjustments(source, { ...NEUTRAL, saturation: -100 }) }, 0)
    const more = at({ data: applyAdjustments(source, { ...NEUTRAL, saturation: 50 }) }, 0)
    expect(less[0]).toBeCloseTo(less[1], 0)
    expect(less[0]).toBeCloseTo(less[2], 0)
    expect(more[0]).toBeGreaterThan(200)
    expect(more[1]).toBeLessThan(50)
    void grey
  })

  it('warmth trades red against blue', () => {
    const source = pixels([[120, 120, 120]])
    const warm = at({ data: applyAdjustments(source, { ...NEUTRAL, temperature: 60 }) }, 0)
    const cool = at({ data: applyAdjustments(source, { ...NEUTRAL, temperature: -60 }) }, 0)
    expect(warm[0]).toBeGreaterThan(warm[2] as number)
    expect((cool[2] as number)).toBeGreaterThan(cool[0])
  })

  it('shadows lift dark pixels and highlights pull bright ones', () => {
    const dark = pixels([[20, 20, 20]])
    const bright = pixels([[240, 240, 240]])
    const lifted = at({ data: applyAdjustments(dark, { ...NEUTRAL, shadows: 80 }) }, 0)
    const pulled = at({ data: applyAdjustments(bright, { ...NEUTRAL, highlights: -80 }) }, 0)
    expect(lifted[0]).toBeGreaterThan(40)
    expect(pulled[0]).toBeLessThan(240)
  })

  it('vignette darkens the corners and leaves the centre alone', () => {
    const data = new Uint8ClampedArray(9 * 9 * 4).fill(200)
    for (let i = 3; i < data.length; i += 4) data[i] = 255
    const image: PixelImage = { data, width: 9, height: 9 }
    const result = applyAdjustments(image, { ...NEUTRAL, vignette: 80 })
    const centre = (4 * 9 + 4) << 2
    const corner = 0
    expect(result[centre] as number).toBe(200)
    expect(result[corner] as number).toBeLessThan(160)
  })

  it('unsharp mask pushes an edge apart instead of blurring it', () => {
    // a hard vertical edge: 0,0,200,200
    const data = new Uint8ClampedArray(4 * 4 * 4)
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const i = (y * 4 + x) << 2
        const value = x < 2 ? 40 : 210
        data[i] = value
        data[i + 1] = value
        data[i + 2] = value
        data[i + 3] = 255
      }
    }
    const sharpened = unsharpMask(data, 4, 4, 1)
    // the dark side of the edge gets darker, the bright side brighter
    expect(sharpened[(1 * 4 + 1) << 2] as number).toBeLessThan(40)
    expect(sharpened[(1 * 4 + 2) << 2] as number).toBeGreaterThan(210)
  })

  it('auto enhance reports only slider values it can justify', () => {
    // a flat, blue-cast mid grey: no stretch to do, but the cast is corrected
    const flat = pixels(Array.from({ length: 16 }, () => [110, 120, 140] as [number, number, number]))
    const params = autoEnhance(flat)
    expect(params.temperature).toBeGreaterThan(0)
    expect(Math.abs(params.contrast)).toBeLessThanOrEqual(40)
    for (const control of ADJUST_CONTROLS) expect(params[control.key]).toBeTypeOf('number')

    // a dark image gets brightened, a bright one does not
    const dark = pixels(Array.from({ length: 16 }, () => [20, 20, 20] as [number, number, number]))
    expect(autoEnhance(dark).brightness).toBeGreaterThan(0)
  })
})
