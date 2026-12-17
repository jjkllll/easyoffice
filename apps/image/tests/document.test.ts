import { describe, expect, it } from 'vitest'
import { IMAGE_GEN_PLACEHOLDER, availableModels } from '../src/shared/ai-model'
import {
  applyRatio,
  clampCrop,
  describeOp,
  fitLongEdge,
  formatBytes,
  sizeAfter,
  type Op,
} from '../src/renderer/src/document'
import {
  defaultQuality,
  encodeToTargetSize,
  extensionFor,
  suggestName,
} from '../src/renderer/src/export'

describe('document geometry', () => {
  it('rotating a quarter turn swaps the axes, two turns do not', () => {
    expect(sizeAfter({ width: 400, height: 300 }, [{ kind: 'rotate', turns: 1 }])).toEqual({
      width: 300,
      height: 400,
    })
    expect(sizeAfter({ width: 400, height: 300 }, [{ kind: 'rotate', turns: 2 }])).toEqual({
      width: 400,
      height: 300,
    })
  })

  it('replays the stack in order', () => {
    const ops: Op[] = [
      { kind: 'crop', rect: { x: 10, y: 10, width: 200, height: 100 } },
      { kind: 'rotate', turns: 1 },
      { kind: 'flip', axis: 'horizontal' },
    ]
    expect(sizeAfter({ width: 800, height: 600 }, ops)).toEqual({ width: 100, height: 200 })
  })

  it('keeps a crop inside the bounds and above the minimum side', () => {
    const bounds = { width: 100, height: 80 }
    expect(clampCrop(bounds, { x: 90, y: 70, width: 50, height: 50 })).toEqual({
      x: 50,
      y: 30,
      width: 50,
      height: 50,
    })
    const tiny = clampCrop(bounds, { x: 0, y: 0, width: 1, height: 1 })
    expect(tiny.width).toBeGreaterThanOrEqual(8)
    expect(tiny.height).toBeGreaterThanOrEqual(8)
  })

  it('applies a ratio preset centred on the current crop', () => {
    const square = applyRatio({ x: 0, y: 0, width: 400, height: 300 }, 1, {
      width: 400,
      height: 300,
    })
    expect(square.width).toBe(square.height)
    expect(square.x + square.width / 2).toBeCloseTo(200, 0)
  })

  it('caps the long edge without upscaling', () => {
    expect(fitLongEdge({ width: 4000, height: 3000 }, 1920)).toEqual({ width: 1920, height: 1440 })
    expect(fitLongEdge({ width: 800, height: 600 }, 1920)).toEqual({ width: 800, height: 600 })
  })

  it('describes ops for the history panel and formats sizes', () => {
    expect(describeOp({ kind: 'crop', rect: { x: 0, y: 0, width: 20, height: 10 } })).toBe(
      '裁剪 20×10',
    )
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.00 MB')
  })
})

/** A canvas stand-in: the compression search only reads `toBlob` output sizes. */
function fakeCanvas(sizeFor: (quality: number) => number) {
  return {
    width: 100,
    height: 100,
    toBlob: (cb: (blob: Blob | null) => void) => cb(null),
  } as unknown as HTMLCanvasElement & { sizeFor: typeof sizeFor }
}

describe('size-targeted compression', () => {
  it('picks the highest quality that fits the budget', async () => {
    const canvas = fakeCanvas(() => 0)
    // bigger quality -> bigger file, crossing 100 KB around q=0.5
    const encode = async (_canvas: unknown, options: { quality?: number }) => {
      const quality = options.quality ?? 1
      return { size: quality * 200 * 1024, type: 'image/jpeg' } as unknown as Blob
    }
    const result = await encodeToTargetSize(canvas, { format: 'jpeg' }, 100 * 1024, encode as never)
    expect(result.blob.size).toBeLessThanOrEqual(100 * 1024)
    expect(result.quality).toBeLessThanOrEqual(0.52)
    expect(result.overTarget).toBe(false)
  })

  it('reports over-target instead of pretending it fit', async () => {
    const canvas = fakeCanvas(() => 0)
    const encode = async () => ({ size: 900 * 1024 }) as unknown as Blob
    const result = await encodeToTargetSize(canvas, { format: 'jpeg' }, 100 * 1024, encode as never)
    expect(result.overTarget).toBe(true)
  })
})

describe('export naming', () => {
  it('maps formats to extensions and default quality', () => {
    expect(extensionFor('jpeg')).toBe('jpg')
    expect(extensionFor('webp')).toBe('webp')
    expect(defaultQuality('jpeg')).toBe(0.9)
    expect(defaultQuality('png')).toBe(1)
  })

  it('renames the output for the chosen format', () => {
    expect(suggestName('holiday.photo.png', 'jpeg')).toBe('holiday.photo.jpg')
    expect(suggestName('no-extension', 'webp')).toBe('no-extension.webp')
  })
})

describe('reserved region generation', () => {
  it('lists the placeholder generator but never offers it for download', () => {
    expect(IMAGE_GEN_PLACEHOLDER.kind).toBe('imageGen')
    expect(IMAGE_GEN_PLACEHOLDER.available).toBe(false)
    // the matting models stay the only ones a user can actually fetch
    expect(availableModels().every((model) => model.kind === 'matte')).toBe(true)
    expect(availableModels().map((model) => model.id)).toEqual(['u2netp'])
  })

  it('records a generated region as a read-only op with a readable label', () => {
    const op = {
      kind: 'generated' as const,
      prompt: 'a red paper plane on white',
      modelId: 'sd-turbo-lite',
      rect: { x: 10, y: 20, width: 100, height: 80 },
    }
    expect(describeOp(op)).toBe('生成：a red paper ')
  })
})
