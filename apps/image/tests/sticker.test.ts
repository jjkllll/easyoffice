import { describe, expect, it } from 'vitest'
import {
  MARK_PAINTS,
  MARK_SHAPES,
  STICKERS,
  drawSticker,
  hasGeometry,
  hitsText,
  stickerBox,
  textBounds,
  textFont,
  type Stroke,
} from '../src/renderer/src/mark'

/** records what a sticker asks the 2D context to do */
function recorder() {
  const calls: string[] = []
  const ctx = {
    beginPath: () => calls.push('beginPath'),
    moveTo: () => calls.push('moveTo'),
    lineTo: () => calls.push('lineTo'),
    quadraticCurveTo: () => calls.push('quadraticCurveTo'),
    bezierCurveTo: () => calls.push('bezierCurveTo'),
    arc: () => calls.push('arc'),
    closePath: () => calls.push('closePath'),
    fill: () => calls.push('fill'),
    stroke: () => calls.push('stroke'),
    fillText: (text: string) => calls.push('fillText ' + text),
    lineWidth: 1,
    lineCap: '',
    strokeStyle: '',
    fillStyle: '',
    font: '',
    textAlign: '',
    textBaseline: '',
  } as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}

const sticker = (id: string, over: Partial<Stroke> = {}): Stroke =>
  ({
    tool: 'sticker',
    color: '#e53935',
    size: 20,
    opacity: 1,
    points: [{ x: 100, y: 100 }],
    sticker: id,
    ...over,
  }) as Stroke

describe('stickers', () => {
  it('offers a sticker tool and a palette of vector shapes', () => {
    // stickers are placed objects, painted along neither a path nor a content
    expect(MARK_SHAPES.length + MARK_PAINTS.length).toBeGreaterThan(0)
    expect(STICKERS.map((entry) => entry.id)).toContain('star')
    expect(STICKERS.length).toBeGreaterThanOrEqual(6)
    for (const entry of STICKERS) expect(entry.label.length).toBeGreaterThan(0)
  })

  it('centres the sticker on the press point, sized from the brush width', () => {
    const box = stickerBox(sticker('star'))
    expect(box.size).toBeGreaterThanOrEqual(60)
    expect(box.x + box.size / 2).toBe(100)
    expect(box.y + box.size / 2).toBe(100)
  })

  it('draws every sticker as a path (and nothing for an unknown one)', () => {
    for (const entry of STICKERS) {
      const { ctx, calls } = recorder()
      drawSticker(ctx, sticker(entry.id))
      expect(calls.length, entry.id).toBeGreaterThan(0)
      expect(calls.some((call) => call === 'fill' || call === 'stroke')).toBe(true)
    }

    const unknown = recorder()
    drawSticker(unknown.ctx, sticker('not-a-sticker'))
    expect(unknown.calls).toEqual([])
  })

  it('needs a sticker id before it counts as something to draw', () => {
    expect(hasGeometry(sticker('star'))).toBe(true)
    expect(hasGeometry({ ...sticker('star'), sticker: undefined })).toBe(false)
  })
})

describe('text geometry (for dragging placed text)', () => {
  const measure = (text: string, font: string) => ({
    width: text.length * Number.parseInt(font, 10) * 0.6,
    height: Number.parseInt(font, 10),
  })
  const textStroke = (over: Partial<Stroke> = {}): Stroke => ({
    tool: 'text',
    color: '#e53935',
    size: 8,
    opacity: 1,
    points: [{ x: 100, y: 50 }],
    text: '看这里',
    ...over,
  })

  it('measures at four times the brush width', () => {
    expect(textFont(textStroke({ size: 8 }))).toContain('32px')
  })

  it('reports a box anchored at the text point', () => {
    const box = textBounds(textStroke(), measure)
    expect(box.x).toBe(100)
    expect(box.y).toBe(50)
    expect(box.width).toBeGreaterThan(0)
  })

  it('hits inside the box, misses outside, and never claims a non-text stroke', () => {
    expect(hitsText(textStroke(), { x: 110, y: 60 }, measure)).toBe(true)
    expect(hitsText(textStroke(), { x: 400, y: 300 }, measure)).toBe(false)
    expect(hitsText(textStroke({ tool: 'brush' }), { x: 110, y: 60 }, measure)).toBe(false)
  })
})