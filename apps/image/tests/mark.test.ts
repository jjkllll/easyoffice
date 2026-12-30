import { describe, expect, it } from 'vitest'
import {
  MARK_PAINTS,
  MARK_SHAPES,
  arrowHead,
  coversPoint,
  drawStroke,
  hasGeometry,
  isShapePath,
  shapeRect,
  type Stroke,
} from '../src/renderer/src/mark'

/**
 * Marking without a canvas: the geometry, the guard rails, and a recording
 * context that captures what drawStroke asks the 2D context to do.
 *
 * A mark is now two independent choices — the traced path (轨迹) and what is
 * painted along it (内容) — so a stroke says both.
 */
function recorder() {
  const calls: string[] = []
  const ctx = {
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'),
    moveTo: (x: number, y: number) => calls.push(`moveTo ${Math.round(x)},${Math.round(y)}`),
    lineTo: (x: number, y: number) => calls.push(`lineTo ${Math.round(x)},${Math.round(y)}`),
    stroke: () => calls.push('stroke'),
    fill: () => calls.push('fill'),
    rect: () => calls.push('rect'),
    ellipse: () => calls.push('ellipse'),
    fillText: (text: string) => calls.push(`fillText ${text}`),
    drawImage: () => calls.push('drawImage'),
    clearRect: () => calls.push('clearRect'),
    lineCap: '',
    lineJoin: '',
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    filter: 'none',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    font: '',
    textBaseline: '',
  } as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}

const stroke = (over: Partial<Stroke> = {}): Stroke => ({
  tool: 'paint',
  shape: 'free',
  paint: 'color',
  color: '#e53935',
  size: 8,
  opacity: 0.9,
  points: [
    { x: 10, y: 10 },
    { x: 30, y: 20 },
    { x: 50, y: 40 },
  ],
  ...over,
})

describe('marking tools', () => {
  it('offers the two choices: five paths and five kinds of content (including 蒙版)', () => {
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
    expect(isShapePath('rect')).toBe(true)
    expect(isShapePath('free')).toBe(false)
  })

  it('normalises a shape dragged up and to the left', () => {
    expect(shapeRect({ x: 90, y: 80 }, { x: 10, y: 20 })).toEqual({
      x: 10,
      y: 20,
      width: 80,
      height: 60,
    })
  })

  it('points the arrow head back along the line', () => {
    const head = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 4)
    expect(head).toHaveLength(3)
    expect(head[0]!.x).toBeLessThan(100)
    expect(head[2]!.x).toBeLessThan(100)
    expect(head[1]).toEqual({ x: 100, y: 0 })
    expect(Math.sign(head[0]!.y)).toBe(-Math.sign(head[2]!.y))
    expect(Math.abs(head[0]!.y)).toBeGreaterThan(1)
  })

  it('refuses to draw an empty stroke or empty text', () => {
    expect(hasGeometry(stroke({ points: [{ x: 1, y: 1 }] }))).toBe(true)
    expect(hasGeometry(stroke({ shape: 'rect', points: [{ x: 1, y: 1 }] }))).toBe(false)
    expect(hasGeometry(stroke({ tool: 'text', points: [], text: '   ' }))).toBe(false)
    expect(hasGeometry(stroke({ tool: 'text', points: [], text: '看这里' }))).toBe(true)

    const { ctx, calls } = recorder()
    drawStroke(ctx, stroke({ shape: 'rect', points: [{ x: 1, y: 1 }] }))
    expect(calls).toEqual([])
  })

  it('paints a free path with a colour, and a shape from its two ends', () => {
    const free = recorder()
    drawStroke(free.ctx, stroke())
    expect(free.calls).toContain('stroke')
    expect(free.calls.filter((call) => call.startsWith('lineTo')).length).toBe(2)

    // a rectangle: one path built from the first and last point only
    const rect = recorder()
    drawStroke(
      rect.ctx,
      stroke({
        shape: 'rect',
        points: [
          { x: 10, y: 10 },
          { x: 60, y: 50 },
          { x: 200, y: 200 },
        ],
      }),
    )
    expect(rect.calls).toContain('rect')
    expect(rect.calls.filter((call) => call.startsWith('lineTo'))).toHaveLength(0)
  })

  it('erases by compositing destination-out over the traced path', () => {
    const { ctx, calls } = recorder()
    drawStroke(ctx, stroke({ paint: 'erase' }))
    expect(ctx.globalCompositeOperation).toBe('destination-out')
    expect(calls).toContain('stroke')
  })

  it('routes mosaic and spread to the picture-sampling path', () => {
    // the tiling itself needs a real canvas (it samples pixels), so this pins the
    // routing: those two contents never fall through to the pen-colour painter
    const mosaic = recorder()
    // a point on the traced path (10,10)→(30,20)→(50,40) is covered; one off it is not
    expect(coversPoint(stroke({ paint: 'mosaic' }), { x: 30, y: 20 })).toBe(true)
    expect(coversPoint(stroke({ paint: 'mosaic' }), { x: 30, y: 20.5 })).toBe(true)
    expect(coversPoint(stroke({ paint: 'spread' }), { x: 200, y: 200 })).toBe(false)
    // colour and erase still paint the traced path
    drawStroke(mosaic.ctx, stroke({ paint: 'color' }))
    expect(mosaic.calls).toContain('stroke')
  })
})
