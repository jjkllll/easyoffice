/**
 * The render pipeline: replay the op stack onto a canvas.
 *
 * Every intermediate canvas is sized `source × scale`, so the preview can run at
 * display resolution while export runs at full resolution through the same code.
 * The op handlers are deliberately separate functions: a new op means a new case
 * here and a label in document.ts, nothing else.
 */
import { applyAdjustments, isNeutral } from './adjust'
import { applyFilter } from './filters'
import { drawStroke } from './mark'
import { rotatedSize, type Op, type Size } from './document'
import { removeBackground } from '@easyoffice/ui/cutout'
import { applyMask } from './ai-cutout'

export interface RenderOptions {
  /** 0 < scale <= 1: render at a fraction of the source resolution */
  scale?: number
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return canvas
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('the canvas has no 2D context')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return ctx
}

/** Draw the source at `scale` into a fresh canvas. */
function drawSource(source: CanvasImageSource, size: Size, scale: number): HTMLCanvasElement {
  const canvas = createCanvas(size.width * scale, size.height * scale)
  context2d(canvas).drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas
}

function applyOp(current: HTMLCanvasElement, op: Op, scale: number): HTMLCanvasElement {
  switch (op.kind) {
    case 'crop': {
      const sx = Math.round(op.rect.x * scale)
      const sy = Math.round(op.rect.y * scale)
      const sw = Math.max(1, Math.round(op.rect.width * scale))
      const sh = Math.max(1, Math.round(op.rect.height * scale))
      const canvas = createCanvas(sw, sh)
      context2d(canvas).drawImage(current, sx, sy, sw, sh, 0, 0, sw, sh)
      return canvas
    }
    case 'rotate': {
      const swap = op.turns % 2 === 1
      const canvas = createCanvas(
        swap ? current.height : current.width,
        swap ? current.width : current.height,
      )
      const ctx = context2d(canvas)
      ctx.translate(canvas.width / 2, canvas.height / 2)
      ctx.rotate((op.turns * Math.PI) / 2)
      ctx.drawImage(current, -current.width / 2, -current.height / 2)
      return canvas
    }
    case 'flip': {
      const canvas = createCanvas(current.width, current.height)
      const ctx = context2d(canvas)
      if (op.axis === 'horizontal') {
        ctx.translate(canvas.width, 0)
        ctx.scale(-1, 1)
      } else {
        ctx.translate(0, canvas.height)
        ctx.scale(1, -1)
      }
      ctx.drawImage(current, 0, 0)
      return canvas
    }
    case 'resize': {
      const canvas = createCanvas(op.width * scale, op.height * scale)
      context2d(canvas).drawImage(current, 0, 0, canvas.width, canvas.height)
      return canvas
    }
    case 'canvas': {
      const canvas = createCanvas(op.width, op.height)
      const ctx = context2d(canvas)
      if (op.fill) {
        ctx.fillStyle = op.fill
        ctx.fillRect(0, 0, canvas.width, canvas.height)
      }
      // centred, or pinned to the top-left: the picture keeps its pixels either way
      const x = op.anchor === 'center' ? Math.round((canvas.width - current.width) / 2) : 0
      const y = op.anchor === 'center' ? Math.round((canvas.height - current.height) / 2) : 0
      ctx.drawImage(current, x, y)
      return canvas
    }
    case 'straighten': {
      const radians = (op.degrees * Math.PI) / 180
      // the size sizeAfter() reports, so the canvas and the document agree
      const { width, height } = rotatedSize(
        { width: current.width, height: current.height },
        op.degrees,
      )
      const canvas = createCanvas(width, height)
      const ctx = context2d(canvas)
      if (op.fill) {
        ctx.fillStyle = op.fill
        ctx.fillRect(0, 0, width, height)
      }
      ctx.translate(width / 2, height / 2)
      ctx.rotate(radians)
      ctx.drawImage(current, -current.width / 2, -current.height / 2)
      return canvas
    }
    case 'cutout': {
      const ctx = current.getContext('2d')
      if (!ctx) return current
      const image = ctx.getImageData(0, 0, current.width, current.height)
      const result = removeBackground(
        { data: image.data, width: current.width, height: current.height },
        op.tolerance,
        // an eyedropper pick removes that colour everywhere it is connected to
        // the edge, instead of the auto-sampled border colours
        op.color ? [op.color] : undefined,
      )
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(result.data), current.width, current.height),
        0,
        0,
      )
      return current
    }
    case 'aiCutout': {
      const ctx = current.getContext('2d')
      if (!ctx) return current
      // the mask is the model's own resolution; sampling scales it to this canvas
      applyMask(ctx, { data: op.mask, width: op.width, height: op.height }, current.width, current.height)
      return current
    }
    case 'generated':
      // reserved: the pixels of a generated region live in the layer that holds
      // them; this op only records where they came from
      return current
    case 'adjust': {
      if (isNeutral(op.params)) return current
      const ctx = current.getContext('2d')
      if (!ctx) return current
      const image = ctx.getImageData(0, 0, current.width, current.height)
      const adjusted = applyAdjustments(
        { data: image.data, width: current.width, height: current.height },
        op.params,
      )
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(adjusted), current.width, current.height),
        0,
        0,
      )
      return current
    }
    case 'filter': {
      if (op.strength <= 0) return current
      const ctx = current.getContext('2d')
      if (!ctx) return current
      const image = ctx.getImageData(0, 0, current.width, current.height)
      const filtered = applyFilter(
        { data: image.data, width: current.width, height: current.height },
        op.preset,
        op.strength,
      )
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(filtered), current.width, current.height),
        0,
        0,
      )
      return current
    }
    case 'mark': {
      if (op.strokes.length === 0) return current
      const canvas = createCanvas(current.width, current.height)
      const ctx = context2d(canvas)
      ctx.drawImage(current, 0, 0)
      for (const stroke of op.strokes) drawStroke(ctx, stroke, current)
      return canvas
    }
  }
}

/** Apply the whole stack and return the result canvas. */
export function renderOps(
  source: CanvasImageSource,
  sourceSize: Size,
  ops: readonly Op[],
  options: RenderOptions = {},
): HTMLCanvasElement {
  const scale = Math.min(1, Math.max(0.01, options.scale ?? 1))
  let current = drawSource(source, sourceSize, scale)
  for (const op of ops) current = applyOp(current, op, scale)
  return current
}

/** Longest side of a canvas, for the preview cap. */
export function canvasLongSide(canvas: HTMLCanvasElement): number {
  return Math.max(canvas.width, canvas.height)
}
