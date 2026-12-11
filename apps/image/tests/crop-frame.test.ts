import { describe, expect, it } from 'vitest'
import { pickCropHandle, resizeCrop } from '../src/renderer/src/crop-frame'
import { MIN_CROP_SIDE, type Rect, type Size } from '../src/renderer/src/document'

const size: Size = { width: 600, height: 400 }
const full: Rect = { x: 0, y: 0, width: 600, height: 400 }
const preview = { width: 600, height: 400 }

describe('crop frame handles', () => {
  it('grabs a corner, an edge, the inside, or nothing (a new box)', () => {
    expect(pickCropHandle(full, { x: 2, y: 3 }, size, preview)).toBe('nw')
    expect(pickCropHandle(full, { x: 598, y: 397 }, size, preview)).toBe('se')
    expect(pickCropHandle(full, { x: 300, y: 2 }, size, preview)).toBe('n')
    expect(pickCropHandle(full, { x: 2, y: 200 }, size, preview)).toBe('w')
    expect(pickCropHandle(full, { x: 300, y: 200 }, size, preview)).toBe('move')
    expect(pickCropHandle(null, { x: 300, y: 200 }, size, preview)).toBe('new')
  })

  it('widens the hit radius when the preview is scaled down', () => {
    // at half scale, 8 screen px are 16 document px
    expect(pickCropHandle(full, { x: 14, y: 200 }, size, { width: 300, height: 200 })).toBe('w')
    expect(pickCropHandle(full, { x: 20, y: 200 }, size, { width: 300, height: 200 })).toBe('move')
  })
})

describe('resizing the crop frame', () => {
  it('shrinks from the corner the drag grabbed', () => {
    const box = resizeCrop('se', full, -100, -50, size, null)
    expect(box).toEqual({ x: 0, y: 0, width: 500, height: 350 })
  })

  it('keeps the box inside the picture and above the minimum', () => {
    const box = resizeCrop('se', full, 500, 500, size, null)
    expect(box.width).toBe(600)
    expect(box.height).toBe(400)
    const tiny = resizeCrop('w', full, 900, 0, size, null)
    expect(tiny.width).toBeGreaterThanOrEqual(MIN_CROP_SIDE)
  })

  it('moves the whole box without changing its size', () => {
    const start: Rect = { x: 100, y: 100, width: 200, height: 150 }
    const box = resizeCrop('move', start, 50, 20, size, null)
    expect(box).toEqual({ x: 150, y: 120, width: 200, height: 150 })
  })

  it('applies a ratio preset while dragging', () => {
    const start: Rect = { x: 0, y: 0, width: 400, height: 400 }
    const box = resizeCrop('e', start, 200, 0, size, 1)
    expect(box.width / box.height).toBeCloseTo(1, 2)
  })
})
