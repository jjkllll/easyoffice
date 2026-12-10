/**
 * Marking tools: brush, eraser, highlighter, mosaic, shapes and text.
 *
 * A mark is a stroke of points in document pixels, stored as data in the
 * document's op stack (so undo works and the marks re-render at export size).
 * Drawing touches a canvas, but the maths that decides *what* to draw does not,
 * which keeps the shapes testable in Node.
 */

export type MarkTool =
  | 'brush'
  | 'eraser'
  | 'highlighter'
  | 'mosaic'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'text'

export interface MarkPoint {
  x: number
  y: number
}

export interface Stroke {
  tool: MarkTool
  /** '#rrggbb' */
  color: string
  /** line width in document pixels */
  size: number
  /** 0..1 */
  opacity: number
  points: MarkPoint[]
  /** text tool only */
  text?: string
  /** mosaic block size in document pixels */
  cell?: number
}

export const MARK_TOOLS: ReadonlyArray<{ tool: MarkTool; label: string; shape?: boolean }> = [
  { tool: 'brush', label: '画笔' },
  { tool: 'highlighter', label: '荧光笔' },
  { tool: 'eraser', label: '橡皮擦' },
  { tool: 'mosaic', label: '马赛克' },
  { tool: 'rect', label: '矩形', shape: true },
  { tool: 'ellipse', label: '椭圆', shape: true },
  { tool: 'line', label: '直线', shape: true },
  { tool: 'arrow', label: '箭头', shape: true },
  { tool: 'text', label: '文字' },
]

export const MARK_COLORS = ['#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#000000', '#ffffff']

/** what a stroke's first point means for a shape: start and end, not a path */
export function isShapeTool(tool: MarkTool): boolean {
  return tool === 'rect' || tool === 'ellipse' || tool === 'line' || tool === 'arrow'
}

/** the rectangle spanned by two points, normalised to positive width/height */
export function shapeRect(
  from: MarkPoint,
  to: MarkPoint,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  }
}

/** six points of an arrow head at `to`, sized from the line width */
export function arrowHead(from: MarkPoint, to: MarkPoint, size: number): MarkPoint[] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const length = Math.max(10, size * 3)
  const spread = Math.PI / 7
  return [
    { x: to.x - length * Math.cos(angle - spread), y: to.y - length * Math.sin(angle - spread) },
    { x: to.x, y: to.y },
    { x: to.x - length * Math.cos(angle + spread), y: to.y - length * Math.sin(angle + spread) },
  ]
}

/** minimum points a stroke needs before it draws anything */
export function hasGeometry(stroke: Stroke): boolean {
  if (stroke.tool === 'text') return Boolean(stroke.text?.trim())
  return stroke.points.length >= (isShapeTool(stroke.tool) ? 2 : 1)
}

/**
 * Paint one stroke onto `ctx`. `source` is the picture underneath, needed by the
 * mosaic (it samples real pixels); every other tool ignores it.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  source?: CanvasImageSource,
): void {
  if (!hasGeometry(stroke)) return
  const first = stroke.points[0] as MarkPoint
  const last = stroke.points[stroke.points.length - 1] as MarkPoint

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = stroke.size
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  ctx.globalAlpha = stroke.opacity

  if (stroke.tool === 'eraser') {
    // erases earlier marks, never the photo (it lives on its own layer)
    ctx.globalCompositeOperation = 'destination-out'
    ctx.globalAlpha = 1
    ctx.beginPath()
    ctx.moveTo(first.x, first.y)
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.stroke()
    ctx.restore()
    return
  }

  if (stroke.tool === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply'
    ctx.globalAlpha = Math.min(0.5, stroke.opacity)
    ctx.lineWidth = stroke.size * 2.5
    ctx.beginPath()
    ctx.moveTo(first.x, first.y)
    for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.stroke()
    ctx.restore()
    return
  }

  if (stroke.tool === 'mosaic') {
    if (source) paintMosaic(ctx, stroke, source)
    ctx.restore()
    return
  }

  if (stroke.tool === 'text') {
    ctx.font = `${stroke.size * 4}px "Segoe UI", "Microsoft YaHei", sans-serif`
    ctx.textBaseline = 'top'
    ctx.fillText(stroke.text ?? '', first.x, first.y)
    ctx.restore()
    return
  }

  if (stroke.tool === 'rect') {
    const rect = shapeRect(first, last)
    ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
    ctx.restore()
    return
  }

  if (stroke.tool === 'ellipse') {
    const rect = shapeRect(first, last)
    ctx.beginPath()
    ctx.ellipse(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
      Math.max(0.5, rect.width / 2),
      Math.max(0.5, rect.height / 2),
      0,
      0,
      Math.PI * 2,
    )
    ctx.stroke()
    ctx.restore()
    return
  }

  if (stroke.tool === 'line' || stroke.tool === 'arrow') {
    ctx.beginPath()
    ctx.moveTo(first.x, first.y)
    ctx.lineTo(last.x, last.y)
    ctx.stroke()
    if (stroke.tool === 'arrow') {
      const [left, tip, right] = arrowHead(first, last, stroke.size) as [MarkPoint, MarkPoint, MarkPoint]
      ctx.beginPath()
      ctx.moveTo(left.x, left.y)
      ctx.lineTo(tip.x, tip.y)
      ctx.lineTo(right.x, right.y)
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  // brush: a smooth path through the sampled points
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
  ctx.stroke()
  ctx.restore()
}

/** Pixelate under the stroke by sampling `source` in blocks. */
function paintMosaic(ctx: CanvasRenderingContext2D, stroke: Stroke, source: CanvasImageSource): void {
  const cell = Math.max(4, stroke.cell ?? stroke.size * 2)
  const scratch = document.createElement('canvas')
  scratch.width = 1
  scratch.height = 1
  const one = scratch.getContext('2d')
  if (!one) return
  for (const point of stroke.points) {
    const left = Math.round(point.x - cell / 2)
    const top = Math.round(point.y - cell / 2)
    one.clearRect(0, 0, 1, 1)
    one.drawImage(source, left, top, cell, cell, 0, 0, 1, 1)
    ctx.globalAlpha = 1
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(scratch, left, top, cell, cell)
  }
}
