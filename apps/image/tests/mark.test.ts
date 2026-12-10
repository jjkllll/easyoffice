import { describe, expect, it } from 'vitest'
import {
  MARK_TOOLS,
  arrowHead,
  drawStroke,
  hasGeometry,
  isShapeTool,
  shapeRect,
  type Stroke,
} from '../src/renderer/src/mark'

/**
 * The marking tools without a canvas: geometry, guard rails, and a recording
 * context that captures what drawStroke asks the 2D context to do.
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
    strokeRect: (x: number, y: number, w: number, h: number) =>
      calls.push(`strokeRect ${Math.round(w)}x${Math.round(h)}`),
    ellipse: () => calls.push('ellipse'),
    fillText: (text: string) => calls.push(`fillText ${text}`),
    drawImage: () => calls.push('drawImage'),
    clearRect: () => calls.push('clearRect'),
    lineCap: '',
    lineJoin: '',
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true,
    font: '',
    textBaseline: '',
  } as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}

const stroke = (over: Partial<Stroke> = {}): Stroke => ({
  tool: 'brush',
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
  it('offers the phone-app tool set', () => {
    const tools = MARK_TOOLS.map((entry) => entry.tool)
    expect(tools).toEqual([
      'brush',
      'highlighter',
      'eraser',
      'mosaic',
      'rect',
      'ellipse',
      'line',
      'arrow',
      'text',
      'sticker',
    ])
    expect(isShapeTool('rect')).toBe(true)
    expect(isShapeTool('brush')).toBe(false)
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
    // both barbs sit behind the tip, one on each side of the line
    expect(head[0]!.x).toBeLessThan(100)
    expect(head[2]!.x).toBeLessThan(100)
    expect(head[1]).toEqual({ x: 100, y: 0 })
    expect(Math.sign(head[0]!.y)).toBe(-Math.sign(head[2]!.y))
    expect(Math.abs(head[0]!.y)).toBeGreaterThan(1)
  })

  it('refuses to draw an empty stroke or empty text', () => {
    expect(hasGeometry(stroke({ points: [{ x: 1, y: 1 }] }))).toBe(true)
    expect(hasGeometry(stroke({ tool: 'rect', points: [{ x: 1, y: 1 }] }))).toBe(false)
    expect(hasGeometry(stroke({ tool: 'text', points: [], text: '   ' }))).toBe(false)
    expect(hasGeometry(stroke({ tool: 'text', points: [], text: '看这里' }))).toBe(true)

    const { ctx, calls } = recorder()
    drawStroke(ctx, stroke({ tool: 'rect', points: [{ x: 1, y: 1 }] }))
    expect(calls).toEqual([])
  })

  it('draws a brush as a path and an eraser as destination-out', () => {
    const brush = recorder()
    drawStroke(brush.ctx, stroke())
    expect(brush.calls).toContain('stroke')
    expect(brush.calls.filter((call) => call.startsWith('lineTo'))).toHaveLength(2)

    const eraser = recorder()
    drawStroke(eraser.ctx, stroke({ tool: 'eraser' }))
    expect(eraser.ctx.globalCompositeOperation).toBe('destination-out')
  })

  it('draws shapes from their two ends', () => {
    const rect = recorder()
    drawStroke(rect.ctx, stroke({ tool: 'rect', points: [{ x: 10, y: 20 }, { x: 40, y: 50 }] }))
    expect(rect.calls).toContain('strokeRect 30x30')

    const ellipse = recorder()
    drawStroke(ellipse.ctx, stroke({ tool: 'ellipse', points: [{ x: 0, y: 0 }, { x: 20, y: 10 }] }))
    expect(ellipse.calls).toContain('ellipse')

    const arrow = recorder()
    drawStroke(arrow.ctx, stroke({ tool: 'arrow', points: [{ x: 0, y: 0 }, { x: 60, y: 0 }] }))
    // the shaft, then a two-segment head: three line segments in total
    expect(arrow.calls.filter((call) => call === 'stroke').length).toBeGreaterThanOrEqual(1)
    expect(arrow.calls.filter((call) => call.startsWith('lineTo'))).toHaveLength(3)
  })

  it('draws text at the pressed point', () => {
    const { ctx, calls } = recorder()
    drawStroke(ctx, stroke({ tool: 'text', points: [{ x: 12, y: 34 }], text: '看这里' }))
    expect(calls).toContain('fillText 看这里')
  })
})
