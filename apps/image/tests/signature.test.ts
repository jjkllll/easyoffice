import { describe, expect, it } from 'vitest'
import { placeSignature, trimBounds, type InkImage } from '../src/renderer/src/signature'
import type { Stroke } from '../src/renderer/src/mark'

/** an image with an opaque blob inside a transparent margin */
function withBlob(width: number, height: number, blob: { x: number; y: number; w: number; h: number }): InkImage {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = blob.y; y < blob.y + blob.h; y++) {
    for (let x = blob.x; x < blob.x + blob.w; x++) {
      const i = (y * width + x) * 4
      data[i] = 20
      data[i + 1] = 20
      data[i + 2] = 20
      data[i + 3] = 255
    }
  }
  return { data, width, height }
}

const stroke = (points: Array<[number, number]>, size = 4): Stroke => ({
  tool: 'brush',
  color: '#000000',
  size,
  opacity: 1,
  points: points.map(([x, y]) => ({ x, y })),
})

describe('signature trimming', () => {
  it('returns null when nothing was drawn', () => {
    expect(trimBounds(withBlob(40, 30, { x: 10, y: 10, w: 0, h: 0 }))).toBeNull()
  })

  it('boxes the ink with a little padding, inside the image', () => {
    const bounds = trimBounds(withBlob(100, 80, { x: 20, y: 15, w: 40, h: 30 }), 8, 4)
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBe(16)
    expect(bounds!.y).toBe(11)
    expect(bounds!.width).toBe(48)
    expect(bounds!.height).toBe(38)
  })

  it('never reports a box outside the image', () => {
    const bounds = trimBounds(withBlob(50, 40, { x: 0, y: 0, w: 50, h: 40 }), 8, 10)
    expect(bounds!.x).toBe(0)
    expect(bounds!.y).toBe(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(50)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(40)
  })
})

describe('placing a signature on the picture', () => {
  it('scales the strokes so the ink covers the requested width, centred', () => {
    const placed = placeSignature([stroke([[0, 0], [10, 0]])], { x: 0, y: 0, width: 10, height: 5 }, { x: 200, y: 100 }, 100)
    expect(placed).toHaveLength(1)
    const points = placed[0]!.points
    // 10 px of ink becomes 100 px, centred on (200,100): the box's centre is
    // (5, 2.5), so its top-left corner lands 50 px left and 25 px above it
    expect(points[0]!.x).toBeCloseTo(150, 5)
    expect(points[1]!.x).toBeCloseTo(250, 5)
    expect(points[0]!.y).toBeCloseTo(75, 5)
    // the brush width scales with it
    expect(placed[0]!.size).toBeCloseTo(40, 5)
  })

  it('gives up on an empty box instead of dividing by zero', () => {
    expect(placeSignature([stroke([[0, 0]])], { x: 0, y: 0, width: 0, height: 0 }, { x: 0, y: 0 }, 100)).toEqual([])
  })
})
