import { describe, expect, it } from 'vitest'
import { dragRegionRect, finalizeRegion } from '../src/renderer/src/region-frame'
import type { Rect, Size } from '../src/renderer/src/document'

const bounds: Size = { width: 1000, height: 800 }

describe('region marquee geometry', () => {
  it('normalizes reversed drags and clamps them to the picture', () => {
    expect(dragRegionRect({ x: 400, y: 300 }, { x: 100, y: 50 }, bounds)).toEqual({
      x: 100,
      y: 50,
      width: 300,
      height: 250,
    })
    expect(dragRegionRect({ x: -50, y: -20 }, { x: 1200, y: 900 }, bounds)).toEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 800,
    })
  })

  it('snaps a released marquee to the 64-pixel model grid', () => {
    expect(finalizeRegion({ x: 10, y: 20, width: 70, height: 70 }, bounds).rect).toEqual({
      x: 10,
      y: 20,
      width: 64,
      height: 64,
    })
    expect(finalizeRegion({ x: 100, y: 120, width: 100, height: 100 }, bounds).rect).toEqual({
      x: 100,
      y: 120,
      width: 128,
      height: 128,
    })
  })

  it('keeps the snapped box inside the picture near edges and on odd sizes', () => {
    expect(finalizeRegion({ x: 990, y: 790, width: 100, height: 100 }, bounds).rect).toEqual({
      x: 872,
      y: 672,
      width: 128,
      height: 128,
    })
    const odd: Size = { width: 500, height: 300 }
    expect(finalizeRegion({ x: 0, y: 0, width: 500, height: 300 }, odd).rect).toEqual({
      x: 0,
      y: 0,
      width: 448,
      height: 256,
    })
  })

  it('rejects clicks, oversized drags and pictures smaller than the model minimum', () => {
    const tiny: Rect = { x: 0, y: 0, width: 10, height: 10 }
    expect(finalizeRegion(tiny, bounds)).toEqual({ rect: null, reason: 'too-small' })
    const huge: Rect = { x: 0, y: 0, width: 2049, height: 100 }
    expect(finalizeRegion(huge, bounds)).toEqual({ rect: null, reason: 'too-large' })
    expect(
      finalizeRegion({ x: 0, y: 0, width: 60, height: 60 }, { width: 60, height: 60 }),
    ).toEqual({
      rect: null,
      reason: 'canvas-too-small',
    })
  })
})
