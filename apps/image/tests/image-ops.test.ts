import { describe, expect, it } from 'vitest'
import { describeOp, sizeAfter, type Op } from '../src/renderer/src/document'

/**
 * The geometry of the M4 ops. Rendering is covered by the e2e (it needs a real
 * canvas); what must hold here is the size each op produces, because the app
 * lays out the canvas and the export from these numbers.
 */
describe('canvas, straighten and cutout sizes', () => {
  it('canvas size replaces the document size and ignores the picture', () => {
    const ops: Op[] = [{ kind: 'canvas', width: 800, height: 600, anchor: 'center', fill: '' }]
    expect(sizeAfter({ width: 400, height: 300 }, ops)).toEqual({ width: 800, height: 600 })
  })

  it('a quarter turn stays exact, a half turn does not change the size', () => {
    expect(sizeAfter({ width: 400, height: 300 }, [{ kind: 'straighten', degrees: 90, fill: '' }]))
      .toEqual({ width: 300, height: 400 })
    expect(sizeAfter({ width: 400, height: 300 }, [{ kind: 'straighten', degrees: 180, fill: '' }]))
      .toEqual({ width: 400, height: 300 })
  })

  it('a small angle grows the canvas to the rotated bounding box', () => {
    const size = sizeAfter({ width: 400, height: 300 }, [
      { kind: 'straighten', degrees: 10, fill: '' },
    ])
    // both sides grow, and never shrink below the original
    expect(size.width).toBeGreaterThan(400)
    expect(size.height).toBeGreaterThan(300)
    // the diagonal bounds it from above
    expect(size.width).toBeLessThanOrEqual(Math.ceil(Math.hypot(400, 300)))
  })

  it('cutout and marks leave the size alone', () => {
    const ops: Op[] = [
      { kind: 'cutout', tolerance: 30 },
      { kind: 'mark', strokes: [] },
    ]
    expect(sizeAfter({ width: 400, height: 300 }, ops)).toEqual({ width: 400, height: 300 })
  })

  it('labels the new ops for the history panel', () => {
    expect(describeOp({ kind: 'canvas', width: 800, height: 600, anchor: 'center', fill: '' })).toBe(
      '画布 800×600',
    )
    expect(describeOp({ kind: 'straighten', degrees: -7.5, fill: '' })).toBe('旋转 -7.5°')
    expect(describeOp({ kind: 'cutout', tolerance: 30 })).toBe('去背景')
  })
})
