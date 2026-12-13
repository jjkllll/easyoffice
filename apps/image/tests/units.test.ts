import { describe, expect, it } from 'vitest'
import {
  fromPixels,
  presetsFor,
  resolveCanvasSize,
  toPixels,
  MAX_CANVAS_SIDE,
} from '../src/renderer/src/units'

/**
 * New-canvas sizes are typed in the unit the person thinks in (px for screens,
 * mm/cm/in + DPI for print). Everything the editor stores is pixels, so these
 * conversions are the whole contract; a wrong rate is a wrong canvas.
 */
describe('toPixels', () => {
  it('takes pixels as pixels, whatever the DPI', () => {
    expect(toPixels(1920, 'px', 72)).toBe(1920)
    expect(toPixels(1920, 'px', 300)).toBe(1920)
  })

  it('converts millimetres at the chosen DPI (A4 at 300 DPI is 2480 x 3508)', () => {
    expect(toPixels(210, 'mm', 300)).toBe(2480)
    expect(toPixels(297, 'mm', 300)).toBe(3508)
  })

  it('converts centimetres and inches', () => {
    expect(toPixels(2.54, 'cm', 300)).toBe(300)
    expect(toPixels(8.5, 'in', 72)).toBe(612)
    expect(toPixels(11, 'in', 72)).toBe(792)
  })

  it('never returns 0 for a positive length', () => {
    expect(toPixels(0.01, 'mm', 72)).toBe(1)
    expect(toPixels(0, 'px')).toBe(0)
    expect(toPixels(-5, 'px')).toBe(0)
  })
})

describe('fromPixels', () => {
  it('round-trips the sizes the dialog shows', () => {
    expect(fromPixels(2480, 'mm', 300)).toBe(210)
    expect(fromPixels(612, 'in', 72)).toBe(8.5)
  })
})

describe('presetsFor', () => {
  it('offers only the presets of the chosen unit', () => {
    expect(presetsFor('px').every((preset) => preset.unit === 'px')).toBe(true)
    expect(presetsFor('mm').some((preset) => preset.label.startsWith('A4'))).toBe(true)
    expect(presetsFor('cm')).toEqual([])
  })
})

describe('resolveCanvasSize', () => {
  it('accepts a normal size and reports pixels', () => {
    expect(resolveCanvasSize({ width: 1920, height: 1080, unit: 'px', dpi: 72 })).toEqual({
      ok: true,
      width: 1920,
      height: 1080,
    })
    expect(resolveCanvasSize({ width: 210, height: 297, unit: 'mm', dpi: 300 })).toEqual({
      ok: true,
      width: 2480,
      height: 3508,
    })
  })

  it('refuses zero and absurd sizes instead of allocating them', () => {
    expect(resolveCanvasSize({ width: 0, height: 10, unit: 'px', dpi: 72 }).ok).toBe(false)
    const huge = resolveCanvasSize({ width: MAX_CANVAS_SIDE + 1, height: 10, unit: 'px', dpi: 72 })
    expect(huge.ok).toBe(false)
  })
})
