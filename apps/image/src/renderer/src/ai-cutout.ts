/**
 * AI background removal: one general matting model, always run natively in the
 * main-process worker (onnxruntime-node, CPU).
 *
 * There is no renderer-side ONNX anymore. A WebGPU session on a machine without
 * a real GPU (software adapter) runs a 320² pass in minutes, and a 1024² graph
 * cannot fit the wasm heap at all — both showed up as "去背景卡住/200 秒". The
 * native CPU worker runs the same model in ~1–2 seconds.
 */
import { modelById } from '../../shared/ai-model'

export function explainRunError(error: unknown): string {
  const text = String(error)
  if (/^d+$/.test(text.trim())) {
    return '内存不足：这台机器暂时给不出模型所需的内存。关掉几个程序再试。'
  }
  return text.slice(0, 200)
}

/**
 * Matting through the main process: resize the picture to the model's square,
 * hand the RGBA over IPC, and get the alpha mask back. The graph runs in the
 * CPU worker, so the UI thread is never blocked.
 */
export async function segmentOnCpu(source: CanvasImageSource, modelId: string): Promise<Mask> {
  const model = modelById(modelId)
  const side = model.inputSide
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2D context for the model input')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, side, side)
  const { data } = ctx.getImageData(0, 0, side, side)
  const result = await window.imageApi.aiCutoutCpu({
    modelId,
    side,
    rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  })
  return { data: new Uint8Array(result.mask), width: result.side, height: result.side }
}

export interface Mask {
  /** 0 = background, 255 = keep; sampled bilinearly when applied */
  data: Uint8Array
  width: number
  height: number
}

/**
 * Model output -> 0..255 mask. `probability` says the export already ends in a
 * sigmoid (U2Net does); other exports emit logits and need one applied here.
 */
export function outputToMask(
  values: Float32Array,
  width: number,
  height: number,
  probability: boolean,
): Mask {
  const data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) {
    const value = values[i] ?? 0
    const p = probability ? value : 1 / (1 + Math.exp(-value))
    data[i] = Math.round(Math.max(0, Math.min(1, p)) * 255)
  }
  return { data, width, height }
}

/**
 * Multiply a canvas' alpha by the mask. Bilinear sampling keeps soft edges
 * instead of the stair-steps a nearest-neighbour lookup would leave.
 */
export function applyMask(
  ctx: CanvasRenderingContext2D,
  mask: Mask,
  width: number,
  height: number,
): void {
  const image = ctx.getImageData(0, 0, width, height)
  const { data } = image
  const { data: m, width: mw, height: mh } = mask
  for (let y = 0; y < height; y++) {
    const my = ((y + 0.5) / height) * mh - 0.5
    const y0 = Math.max(0, Math.min(mh - 1, Math.floor(my)))
    const y1 = Math.max(0, Math.min(mh - 1, y0 + 1))
    const fy = Math.max(0, Math.min(1, my - y0))
    for (let x = 0; x < width; x++) {
      const mx = ((x + 0.5) / width) * mw - 0.5
      const x0 = Math.max(0, Math.min(mw - 1, Math.floor(mx)))
      const x1 = Math.max(0, Math.min(mw - 1, x0 + 1))
      const fx = Math.max(0, Math.min(1, mx - x0))
      const top = (m[y0 * mw + x0] ?? 0) * (1 - fx) + (m[y0 * mw + x1] ?? 0) * fx
      const bottom = (m[y1 * mw + x0] ?? 0) * (1 - fx) + (m[y1 * mw + x1] ?? 0) * fx
      const keep = (top * (1 - fy) + bottom * fy) / 255
      const i = (y * width + x) * 4
      data[i + 3] = Math.round((data[i + 3] ?? 0) * keep)
    }
  }
  ctx.putImageData(image, 0, 0)
}
