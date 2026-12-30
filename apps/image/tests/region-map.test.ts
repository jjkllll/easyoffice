import { describe, expect, it } from 'vitest'
import { applyAffine, forwardDocMatrix, regionImageMatrix } from '../src/renderer/src/region-map'
import type { Op, Rect, Size } from '../src/renderer/src/document'

function roundTrip(sourceSize: Size, docOps: Op[], rect: Rect): Array<{ x: number; y: number }> {
  const forward = forwardDocMatrix(sourceSize, docOps)
  const draw = regionImageMatrix(sourceSize, docOps, rect)
  expect(draw).not.toBeNull()
  const points = [
    { x: 0, y: 0 },
    { x: rect.width, y: 0 },
    { x: 0, y: rect.height },
    { x: rect.width, y: rect.height },
  ]
  return points.map((point) => {
    const base = applyAffine(draw!, point)
    return applyAffine(forward, base)
  })
}

function expectClose(actual: { x: number; y: number }, expected: { x: number; y: number }): void {
  expect(actual.x).toBeCloseTo(expected.x, 4)
  expect(actual.y).toBeCloseTo(expected.y, 4)
}

describe('region placement through document geometry', () => {
  const source: Size = { width: 1000, height: 800 }
  const rect: Rect = { x: 128, y: 128, width: 192, height: 128 }

  it('is identity with no document ops', () => {
    const matrix = regionImageMatrix(source, [], rect)
    expect(matrix).not.toBeNull()
    expect(applyAffine(matrix!, { x: 0, y: 0 })).toEqual({ x: 128, y: 128 })
    expect(applyAffine(matrix!, { x: 192, y: 128 })).toEqual({ x: 320, y: 256 })
  })

  it('maps back through crop, flip, rotate, resize and canvas', () => {
    const cases: Array<{ ops: Op[]; rect: Rect; source?: Size }> = [
      {
        ops: [{ kind: 'crop', rect: { x: 100, y: 80, width: 700, height: 600 } }],
        rect,
      },
      { ops: [{ kind: 'flip', axis: 'horizontal' }], rect },
      { ops: [{ kind: 'flip', axis: 'vertical' }], rect },
      { ops: [{ kind: 'rotate', turns: 1 }], rect: { x: 64, y: 64, width: 128, height: 128 } },
      { ops: [{ kind: 'rotate', turns: 3 }], rect: { x: 64, y: 64, width: 128, height: 128 } },
      {
        ops: [{ kind: 'resize', width: 500, height: 400 }],
        rect: { x: 32, y: 32, width: 128, height: 128 },
      },
      {
        ops: [{ kind: 'canvas', width: 1200, height: 1000, anchor: 'center', fill: '' }],
        rect,
      },
      {
        ops: [{ kind: 'canvas', width: 1200, height: 1000, anchor: 'top-left', fill: '' }],
        rect,
      },
    ]
    for (const item of cases) {
      const round = roundTrip(item.source ?? source, item.ops, item.rect)
      for (let i = 0; i < round.length; i += 1) {
        const point = [
          { x: 0, y: 0 },
          { x: item.rect.width, y: 0 },
          { x: 0, y: item.rect.height },
          { x: item.rect.width, y: item.rect.height },
        ][i]!
        expectClose(round[i]!, {
          x: item.rect.x + point.x,
          y: item.rect.y + point.y,
        })
      }
    }
  })

  it('maps back through a rotated document', () => {
    const ops: Op[] = [{ kind: 'straighten', degrees: 25, fill: '' }]
    const centre: Rect = { x: 350, y: 300, width: 128, height: 128 }
    const round = roundTrip(source, ops, centre)
    expectClose(round[0]!, { x: centre.x, y: centre.y })
    expectClose(round[3]!, { x: centre.x + centre.width, y: centre.y + centre.height })
  })

  it('rejects selections in canvas padding with no base pixels', () => {
    const ops: Op[] = [{ kind: 'canvas', width: 1500, height: 1200, anchor: 'top-left', fill: '' }]
    expect(regionImageMatrix(source, ops, { x: 1100, y: 900, width: 128, height: 128 })).toBeNull()
    expect(
      regionImageMatrix(source, ops, { x: 128, y: 128, width: 128, height: 128 }),
    ).not.toBeNull()
  })
})
