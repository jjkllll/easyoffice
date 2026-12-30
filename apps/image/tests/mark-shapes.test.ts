import { describe, expect, it } from 'vitest'
import {
  MARK_PAINTS,
  MARK_SHAPES,
  coversPoint,
  distanceToSegment,
  hasGeometry,
  isShapePath,
  type Stroke,
} from '../src/renderer/src/mark'

/**
 * Marking is two independent choices: the traced path (轨迹) and what is painted
 * along it (内容). The geometry that decides where a mosaic/spread lands lives
 * here, so a wrong test means a wrongly painted picture.
 */
const stroke = (over: Partial<Stroke> = {}): Stroke => ({
  tool: 'paint',
  shape: 'free',
  paint: 'color',
  color: '#e53935',
  size: 20,
  opacity: 1,
  points: [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ],
  ...over,
})

describe('trajectory and content', () => {
  it('offers five paths and five kinds of content (including 蒙版)', () => {
    expect(MARK_SHAPES.map((entry) => entry.id)).toEqual([
      'free',
      'line',
      'rect',
      'ellipse',
      'arrow',
    ])
    expect(MARK_PAINTS.map((entry) => entry.id)).toEqual([
      'color',
      'erase',
      'mosaic',
      'spread',
      'mask',
    ])
  })

  it('draws a shape from its two ends and a free path from every sample', () => {
    expect(isShapePath('rect')).toBe(true)
    expect(isShapePath('free')).toBe(false)
    expect(hasGeometry(stroke({ shape: 'rect', points: [{ x: 0, y: 0 }] }))).toBe(false)
    expect(hasGeometry(stroke({ shape: 'rect' }))).toBe(true)
    expect(hasGeometry(stroke({ shape: 'free', points: [{ x: 5, y: 5 }] }))).toBe(true)
  })
})

describe('where a paint band covers', () => {
  it('covers a free stroke within half its width, and nothing far away', () => {
    const free = stroke()
    expect(coversPoint(free, { x: 50, y: 5 })).toBe(true)
    expect(coversPoint(free, { x: 50, y: 500 })).toBe(false)
  })

  it('fills a rectangle shape, not only its outline', () => {
    const rect = stroke({
      shape: 'rect',
      points: [
        { x: 10, y: 10 },
        { x: 110, y: 60 },
      ],
    })
    expect(coversPoint(rect, { x: 60, y: 35 })).toBe(true)
    expect(coversPoint(rect, { x: 200, y: 35 })).toBe(false)
  })

  it('fills an ellipse without reaching its bounding box corners', () => {
    const ellipse = stroke({
      shape: 'ellipse',
      points: [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
      ],
    })
    expect(coversPoint(ellipse, { x: 50, y: 50 })).toBe(true)
    expect(coversPoint(ellipse, { x: 2, y: 2 })).toBe(false)
  })

  it('measures distance to a segment, not to its ends', () => {
    expect(distanceToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(3, 5)
    expect(distanceToSegment({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5, 5)
  })
})
