import { describe, expect, it } from 'vitest'
import { FILTER_PRESETS, applyFilter, presetById } from '../src/renderer/src/filters'
import { NEUTRAL, luma, type PixelImage } from '../src/renderer/src/adjust'

/** a small colour picture: a warm patch and a neutral patch */
function sample(): PixelImage {
  const data = new Uint8ClampedArray([
    200, 90, 60, 255,
    120, 130, 140, 255,
    30, 30, 30, 255,
    240, 240, 240, 255,
  ])
  return { data, width: 2, height: 2 }
}

const rgb = (data: Uint8ClampedArray, index: number): [number, number, number] => [
  data[index * 4] as number,
  data[index * 4 + 1] as number,
  data[index * 4 + 2] as number,
]

describe('filter presets', () => {
  it('offers a named preset each, starting at 原图', () => {
    expect(FILTER_PRESETS[0]?.id).toBe('original')
    expect(FILTER_PRESETS.length).toBeGreaterThanOrEqual(8)
    for (const preset of FILTER_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0)
      // every preset carries the full slider set, so the panel can show them
      for (const key of Object.keys(NEUTRAL)) {
        expect(preset.params[key as keyof typeof NEUTRAL]).toBeTypeOf('number')
      }
    }
  })

  it('原图 and strength 0 return the pixels unchanged', () => {
    const source = sample()
    expect([...applyFilter(source, 'original', 100)]).toEqual([...source.data])
    expect([...applyFilter(source, 'mono', 0)]).toEqual([...source.data])
    expect([...applyFilter(source, 'not-a-preset', 100)].length).toBe(source.data.length)
    // an unknown id falls back to 原图 instead of throwing
    expect(presetById('nope').id).toBe('original')
  })

  it('黑白 removes colour but keeps the relative brightness', () => {
    const out = applyFilter(sample(), 'mono', 100)
    const [r, g, b] = rgb(out, 0)
    expect(Math.abs(r - g)).toBeLessThanOrEqual(1)
    expect(Math.abs(g - b)).toBeLessThanOrEqual(1)
    // the warm patch is still brighter than the dark one
    expect(luma(...rgb(out, 0))).toBeGreaterThan(luma(...rgb(out, 2)))
  })

  it('warm and cool move the channels in opposite directions', () => {
    const warm = rgb(applyFilter(sample(), 'warm', 100), 1)
    const cool = rgb(applyFilter(sample(), 'cool', 100), 1)
    expect(warm[0] - warm[2]).toBeGreaterThan(cool[0] - cool[2])
  })

  it('strength blends between the original and the full preset', () => {
    const source = sample()
    const half = applyFilter(source, 'punch', 50)
    const full = applyFilter(source, 'punch', 100)
    const original = rgb(source.data, 0)
    const halfValue = rgb(half, 0)
    const fullValue = rgb(full, 0)
    // half sits between the two, not on either end
    const distance = (a: number, b: number): number => Math.abs(a - b)
    expect(distance(halfValue[0], original[0])).toBeGreaterThan(0)
    expect(distance(halfValue[0], fullValue[0])).toBeGreaterThan(0)
    expect(distance(halfValue[0], original[0])).toBeLessThan(distance(fullValue[0], original[0]) + 1)
  })

  it('复古 pushes a grey patch toward sepia', () => {
    const out = applyFilter(sample(), 'vintage', 100)
    const [, , ] = rgb(out, 1)
    const [r, , b] = rgb(out, 1)
    expect(r).toBeGreaterThan(b)
  })
})
