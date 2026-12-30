/**
 * Marking tools: brush, eraser, highlighter, mosaic, shapes and text.
 *
 * A mark is a stroke of points in document pixels, stored as data in the
 * document's op stack (so undo works and the marks re-render at export size).
 * Drawing touches a canvas, but the maths that decides *what* to draw does not,
 * which keeps the shapes testable in Node.
 */

/**
 * Marking is two independent choices, the way a paint program does it:
 *
 *  - the TRAJECTORY (what path the pointer traces), and
 *  - what is painted ALONG that path (colour, erase, mosaic, spread).
 *
 * Text and stickers are not paths: they are placed objects, so they keep their
 * own tool values and ignore both choices.
 */
/** 'none' arms nothing: the canvas drag does nothing while another section owns it */
export type MarkTool = 'none' | 'paint' | 'text' | 'sticker'

/** what the pointer traces */
export type MarkShape = 'free' | 'line' | 'rect' | 'ellipse' | 'arrow'

/** what gets painted along it */
export type MarkPaint = 'color' | 'erase' | 'mosaic' | 'spread' | 'mask'

export interface MarkPoint {
  x: number
  y: number
}

export interface Stroke {
  tool: MarkTool
  /** paint strokes only: the traced path */
  shape?: MarkShape
  /** paint strokes only: what the path paints */
  paint?: MarkPaint
  /** '#rrggbb' */
  color: string
  /** line width in document pixels */
  size: number
  /** 0..1 */
  opacity: number
  points: MarkPoint[]
  /** text tool only */
  text?: string
  /** sticker tool only */
  sticker?: StickerId
  /** mosaic block size in document pixels */
  cell?: number
}

/** Stickers are drawn as paths, so they need no image assets and scale cleanly. */
export type StickerId =
  'star' | 'heart' | 'check' | 'cross' | 'alert' | 'sparkle' | 'arrow' | 'circle'

export const STICKERS: ReadonlyArray<{ id: StickerId; label: string }> = [
  { id: 'star', label: '星标' },
  { id: 'heart', label: '爱心' },
  { id: 'check', label: '对勾' },
  { id: 'cross', label: '叉号' },
  { id: 'alert', label: '感叹' },
  { id: 'sparkle', label: '闪光' },
  { id: 'arrow', label: '指示' },
  { id: 'circle', label: '圈注' },
]

/** 轨迹: what a stroke traces. */
export const MARK_SHAPES: ReadonlyArray<{ id: MarkShape; label: string }> = [
  { id: 'free', label: '画笔' },
  { id: 'line', label: '直线' },
  { id: 'rect', label: '方框' },
  { id: 'ellipse', label: '椭圆' },
  { id: 'arrow', label: '箭头' },
]

/** 内容: what is painted along the path. */
export const MARK_PAINTS: ReadonlyArray<{ id: MarkPaint; label: string }> = [
  { id: 'color', label: '颜色' },
  { id: 'erase', label: '橡皮擦' },
  { id: 'mosaic', label: '马赛克' },
  { id: 'spread', label: '扩散' },
  { id: 'mask', label: '蒙版' },
]

export const MARK_COLORS = [
  '#e53935',
  '#fb8c00',
  '#fdd835',
  '#43a047',
  '#1e88e5',
  '#8e24aa',
  '#000000',
  '#ffffff',
]

/** what a stroke's points mean: a free path needs many, a shape needs two ends */
export function isShapePath(shape: MarkShape | undefined): boolean {
  return shape !== undefined && shape !== 'free'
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
  if (stroke.tool === 'sticker') return Boolean(stroke.sticker) && stroke.points.length > 0
  return stroke.points.length >= (isShapePath(stroke.shape) ? 2 : 1)
}
/**
 * Trace a stroke's path onto `ctx` (without painting it). Free strokes follow
 * every sampled point; the other shapes follow their first and last point.
 */
export function tracePath(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const first = stroke.points[0] as MarkPoint
  const last = stroke.points[stroke.points.length - 1] as MarkPoint
  const shape = stroke.shape ?? 'free'
  ctx.beginPath()
  if (shape === 'rect' || shape === 'ellipse') {
    const rect = shapeRect(first, last)
    if (shape === 'rect') {
      ctx.rect(rect.x, rect.y, rect.width, rect.height)
    } else {
      ctx.ellipse(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        Math.max(0.5, rect.width / 2),
        Math.max(0.5, rect.height / 2),
        0,
        0,
        Math.PI * 2,
      )
    }
    return
  }
  if (shape === 'line' || shape === 'arrow') {
    ctx.moveTo(first.x, first.y)
    ctx.lineTo(last.x, last.y)
    return
  }
  ctx.moveTo(first.x, first.y)
  for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
}

/**
 * Whether `point` falls inside the band a stroke covers: within half its width
 * of the traced path. Used to paint mosaic/spread only where the stroke is.
 */
export function coversPoint(stroke: Stroke, point: MarkPoint, slack = 0): boolean {
  const half = Math.max(1, stroke.size / 2) + slack
  const shape = stroke.shape ?? 'free'
  if (shape === 'rect' || shape === 'ellipse') {
    const first = stroke.points[0] as MarkPoint
    const last = stroke.points[stroke.points.length - 1] as MarkPoint
    const rect = shapeRect(first, last)
    if (shape === 'rect') {
      return (
        point.x >= rect.x - half &&
        point.x <= rect.x + rect.width + half &&
        point.y >= rect.y - half &&
        point.y <= rect.y + rect.height + half
      )
    }
    const rx = Math.max(0.5, rect.width / 2) + half
    const ry = Math.max(0.5, rect.height / 2) + half
    const nx = (point.x - (rect.x + rect.width / 2)) / rx
    const ny = (point.y - (rect.y + rect.height / 2)) / ry
    return nx * nx + ny * ny <= 1
  }
  // free / line / arrow: distance to the polyline (a shape keeps only its ends)
  const points =
    shape === 'free' ? stroke.points : [stroke.points[0], stroke.points[stroke.points.length - 1]]
  if (points.length === 1) return distance(points[0] as MarkPoint, point) <= half
  for (let i = 1; i < points.length; i++) {
    if (distanceToSegment(point, points[i - 1] as MarkPoint, points[i] as MarkPoint) <= half)
      return true
  }
  return false
}

function distance(a: MarkPoint, b: MarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

/** perpendicular distance from `p` to the segment a→b */
export function distanceToSegment(p: MarkPoint, a: MarkPoint, b: MarkPoint): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq === 0) return distance(p, a)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/**
 * Paint one stroke onto `ctx`: trace the chosen path, then apply the chosen
 * content. Mosaic and spread sample `source` (the picture underneath); colour
 * and erase do not need it.
 */
export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  source?: CanvasImageSource,
): void {
  if (!hasGeometry(stroke)) return
  const first = stroke.points[0] as MarkPoint
  const last = stroke.points[stroke.points.length - 1] as MarkPoint

  if (stroke.tool === 'sticker') {
    ctx.save()
    // the sticker helpers paint with the context's current style, so the pen's
    // colour and opacity have to be set before them
    ctx.fillStyle = stroke.color
    ctx.strokeStyle = stroke.color
    ctx.globalAlpha = stroke.opacity
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    drawSticker(ctx, stroke)
    ctx.restore()
    return
  }
  if (stroke.tool === 'text') {
    ctx.save()
    ctx.globalAlpha = stroke.opacity
    ctx.fillStyle = stroke.color
    ctx.font = textFont(stroke)
    ctx.textBaseline = 'top'
    ctx.fillText(stroke.text ?? '', first.x, first.y)
    ctx.restore()
    return
  }

  const paint = stroke.paint ?? 'color'
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = stroke.size
  ctx.strokeStyle = stroke.color
  ctx.fillStyle = stroke.color
  ctx.globalAlpha = stroke.opacity

  if (paint === 'mosaic' || paint === 'spread') {
    if (source) paintEffect(ctx, stroke, source)
    ctx.restore()
    return
  }

  if (paint === 'erase') {
    // clears this document's pixels: the marks live in the picture, not a layer
    ctx.globalCompositeOperation = 'destination-out'
    ctx.globalAlpha = 1
    // an eraser cursor is a disc, so the erased band matches the pointer
    ctx.lineWidth = Math.max(2, stroke.size)
    tracePath(ctx, stroke)
    if (stroke.shape === 'rect' || stroke.shape === 'ellipse') ctx.fill()
    ctx.stroke()
    ctx.restore()
    return
  }

  tracePath(ctx, stroke)
  ctx.stroke()
  if (stroke.shape === 'arrow') {
    const [left, tip, right] = arrowHead(first, last, stroke.size) as [
      MarkPoint,
      MarkPoint,
      MarkPoint,
    ]
    ctx.beginPath()
    ctx.moveTo(left.x, left.y)
    ctx.lineTo(tip.x, tip.y)
    ctx.lineTo(right.x, right.y)
    ctx.stroke()
  }
  ctx.restore()
}
export function stickerBox(stroke: Stroke): { x: number; y: number; size: number } {
  const point = stroke.points[0] ?? { x: 0, y: 0 }
  const size = Math.max(12, stroke.size * 3)
  return { x: point.x - size / 2, y: point.y - size / 2, size }
}

/** Paint one sticker as a filled path (no assets, scales with the stroke). */
export function drawSticker(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  if (!STICKERS.some((entry) => entry.id === stroke.sticker)) return
  const { x, y, size } = stickerBox(stroke)
  const half = size / 2
  const cx = x + half
  const cy = y + half
  ctx.beginPath()
  switch (stroke.sticker) {
    case 'star': {
      const points = 5
      for (let i = 0; i < points * 2; i++) {
        const radius = i % 2 === 0 ? half : half * 0.45
        const angle = (Math.PI / points) * i - Math.PI / 2
        const px = cx + radius * Math.cos(angle)
        const py = cy + radius * Math.sin(angle)
        if (i === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.closePath()
      ctx.fill()
      return
    }
    case 'heart': {
      ctx.moveTo(cx, cy + half * 0.75)
      ctx.bezierCurveTo(cx - size, cy - half * 0.4, cx - half * 0.5, cy - size, cx, cy - half * 0.2)
      ctx.bezierCurveTo(
        cx + half * 0.5,
        cy - size,
        cx + size,
        cy - half * 0.4,
        cx,
        cy + half * 0.75,
      )
      ctx.closePath()
      ctx.fill()
      return
    }
    case 'check':
      ctx.lineWidth = Math.max(3, size * 0.16)
      ctx.lineCap = 'round'
      ctx.strokeStyle = stroke.color
      ctx.moveTo(x + size * 0.2, cy)
      ctx.lineTo(cx - size * 0.05, y + size * 0.8)
      ctx.lineTo(x + size * 0.85, y + size * 0.22)
      ctx.stroke()
      return
    case 'cross':
      ctx.lineWidth = Math.max(3, size * 0.16)
      ctx.lineCap = 'round'
      ctx.strokeStyle = stroke.color
      ctx.moveTo(x + size * 0.2, y + size * 0.2)
      ctx.lineTo(x + size * 0.8, y + size * 0.8)
      ctx.moveTo(x + size * 0.8, y + size * 0.2)
      ctx.lineTo(x + size * 0.2, y + size * 0.8)
      ctx.stroke()
      return
    case 'alert':
      ctx.arc(cx, cy, half, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.font = `bold ${Math.round(size * 0.7)}px "Segoe UI", sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('!', cx, cy + size * 0.02)
      return
    case 'sparkle': {
      ctx.moveTo(cx, cy - half)
      ctx.quadraticCurveTo(cx + half * 0.2, cy - half * 0.2, cx + half, cy)
      ctx.quadraticCurveTo(cx + half * 0.2, cy + half * 0.2, cx, cy + half)
      ctx.quadraticCurveTo(cx - half * 0.2, cy + half * 0.2, cx - half, cy)
      ctx.quadraticCurveTo(cx - half * 0.2, cy - half * 0.2, cx, cy - half)
      ctx.closePath()
      ctx.fill()
      return
    }
    case 'arrow':
      ctx.lineWidth = Math.max(3, size * 0.14)
      ctx.lineCap = 'round'
      ctx.strokeStyle = stroke.color
      ctx.moveTo(x + size * 0.15, cy)
      ctx.lineTo(x + size * 0.7, cy)
      ctx.moveTo(x + size * 0.55, cy - size * 0.22)
      ctx.lineTo(x + size * 0.8, cy)
      ctx.lineTo(x + size * 0.55, cy + size * 0.22)
      ctx.stroke()
      return
    case 'circle':
      ctx.lineWidth = Math.max(3, size * 0.12)
      ctx.strokeStyle = stroke.color
      ctx.arc(cx, cy, half * 0.9, 0, Math.PI * 2)
      ctx.stroke()
      return
    default:
      return
  }
}

/** The font a text stroke draws with (size scales with the brush width). */
export function textFont(stroke: Stroke): string {
  return `${stroke.size * 4}px "Segoe UI", "Microsoft YaHei", sans-serif`
}

export interface TextMetricsLike {
  width: number
  height: number
}

/**
 * Box a text stroke covers, in document pixels (its point is the top-left).
 * Measured through an injected measurer so the UI can hit-test and the tests can
 * run without a canvas.
 */
export function textBounds(
  stroke: Stroke,
  measure: (text: string, font: string) => TextMetricsLike,
): { x: number; y: number; width: number; height: number } {
  const point = stroke.points[0] ?? { x: 0, y: 0 }
  const size = measure(stroke.text ?? '', textFont(stroke))
  return { x: point.x, y: point.y, width: size.width, height: size.height }
}

/** Whether `point` lands on this text stroke (a few px of slack for fingers). */
export function hitsText(
  stroke: Stroke,
  point: MarkPoint,
  measure: (text: string, font: string) => TextMetricsLike,
  slack = 4,
): boolean {
  if (stroke.tool !== 'text' || !stroke.text) return false
  const box = textBounds(stroke, measure)
  return (
    point.x >= box.x - slack &&
    point.x <= box.x + box.width + slack &&
    point.y >= box.y - slack &&
    point.y <= box.y + box.height + slack
  )
}

/**
 * Mosaic / spread: cover the band the stroke traces, tile by tile, sampling the
 * picture underneath. Mosaic keeps each tile flat (pixelate); spread blurs the
 * sampled tile instead, which reads as a smear.
 */
function paintEffect(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  source: CanvasImageSource,
): void {
  const cell = Math.max(4, stroke.cell ?? stroke.size * 2)
  const scratch = document.createElement('canvas')
  scratch.width = cell
  scratch.height = cell
  const tile = scratch.getContext('2d')
  if (!tile) return
  const bounds = strokeBounds(stroke)
  // a tile every cell px; only those under the stroke are sampled and drawn
  const startX = Math.floor((bounds.x - cell) / cell) * cell
  const startY = Math.floor((bounds.y - cell) / cell) * cell
  ctx.globalAlpha = 1
  for (let y = startY; y <= bounds.y + bounds.height + cell; y += cell) {
    for (let x = startX; x <= bounds.x + bounds.width + cell; x += cell) {
      const centre = { x: x + cell / 2, y: y + cell / 2 }
      if (!coversPoint(stroke, centre)) continue
      if (stroke.paint === 'mosaic') {
        // average the tile down to one pixel, then paint it back flat
        tile.clearRect(0, 0, 1, 1)
        tile.imageSmoothingEnabled = true
        tile.drawImage(source, x, y, cell, cell, 0, 0, 1, 1)
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(scratch, 0, 0, 1, 1, x, y, cell, cell)
      } else {
        // spread: the same pixels, softened, so the detail is smeared away
        tile.clearRect(0, 0, cell, cell)
        tile.filter = `blur(${Math.max(2, cell / 3)}px)`
        tile.drawImage(source, x, y, cell, cell, 0, 0, cell, cell)
        tile.filter = 'none'
        ctx.drawImage(scratch, x, y)
      }
    }
  }
}

/** the box a stroke's points span, padded by its width */
export function strokeBounds(stroke: Stroke): {
  x: number
  y: number
  width: number
  height: number
} {
  const pad = Math.max(1, stroke.size)
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const point of stroke.points) {
    left = Math.min(left, point.x)
    top = Math.min(top, point.y)
    right = Math.max(right, point.x)
    bottom = Math.max(bottom, point.y)
  }
  if (!Number.isFinite(left)) return { x: 0, y: 0, width: 0, height: 0 }
  return {
    x: left - pad,
    y: top - pad,
    width: right - left + pad * 2,
    height: bottom - top + pad * 2,
  }
}
