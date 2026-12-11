/**
 * AI background removal: BiRefNet lite, run locally with onnxruntime-web.
 *
 * The weight lives in the user-data folder (downloaded from the panel), so this
 * module is only ever called once a model exists. Everything is plain
 * preprocess → session → postprocess; there is no server in the loop.
 */
// the wasm-only build: half the bytes of the default bundle, and we never use
// the WebGPU/WebNN backends (their wasm alone is 21 MB)
import * as ort from 'onnxruntime-web/wasm'
import { MODEL_INPUT_SIDE } from '../../shared/ai-model'

/** ImageNet statistics the model was exported with (preprocessor_config.json) */
const MEAN = [0.485, 0.456, 0.406] as const
const STD = [0.229, 0.224, 0.225] as const

let sessionPromise: Promise<ort.InferenceSession> | null = null

/**
 * onnxruntime-web self-hosts its wasm binary. Vite emits it as an asset, and the
 * session needs the directory it landed in (no CDN: the app must work offline).
 */
function configureRuntime(): void {
  // no cross-origin isolation, so no threads; SIMD is available and worth having
  ort.env.wasm.numThreads = 1
  ort.env.wasm.simd = true

  // scripts/copy-ort-wasm.mjs puts the two files in the app's public folder.
  // The path must be ABSOLUTE: a relative one resolves against this bundle
  // (…/assets/index-*.js) and lands on a 404 at …/assets/ort/.
  ort.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href
}

/**
 * ORT's wasm backend aborts with a bare number when the heap cannot hold the
 * run: BiRefNet at 1024² needs around 2 GB of activations, which a memory-tight
 * machine (8 GB shared with Windows and Electron) cannot always give. Turn that
 * number into something a person can act on.
 */
export function explainRunError(error: unknown): string {
  const text = String(error)
  if (/^\d+$/.test(text.trim())) {
    return '内存不足：AI 去背景需要约 2 GB 空闲内存，这台机器暂时给不出来。关掉几个程序再试，或用「取色去背景」。'
  }
  return text.slice(0, 160)
}

/** Load the session once per app run; the weight does not change under us. */
export function loadSession(bytes: Uint8Array): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    configureRuntime()
    sessionPromise = ort.InferenceSession.create(bytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      // the arena/pattern allocators reserve extra pools; at 1024² that is the
      // difference between running and aborting on an 8 GB machine
      enableMemPattern: false,
      enableCpuMemArena: false,
    }).catch((error) => {
      sessionPromise = null
      throw error
    })
  }
  return sessionPromise
}

/** Forget the loaded session (after the model is deleted or replaced). */
export function resetSession(): void {
  sessionPromise = null
}

export interface Mask {
  /** 0 = background, 255 = keep; sampled bilinearly when applied */
  data: Uint8Array
  width: number
  height: number
}

/** Resize the picture to the model's input and lay it out as NCHW, normalized. */
export function toModelInput(source: CanvasImageSource, side = MODEL_INPUT_SIDE): Float32Array {
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('no 2D context for the model input')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, side, side)
  const { data } = ctx.getImageData(0, 0, side, side)
  const out = new Float32Array(3 * side * side)
  const plane = side * side
  for (let i = 0; i < plane; i++) {
    out[i] = ((data[i * 4] ?? 0) / 255 - MEAN[0]) / STD[0]
    out[plane + i] = ((data[i * 4 + 1] ?? 0) / 255 - MEAN[1]) / STD[1]
    out[2 * plane + i] = ((data[i * 4 + 2] ?? 0) / 255 - MEAN[2]) / STD[2]
  }
  return out
}

/** Sigmoid field -> 0..255 mask */
export function logitsToMask(logits: Float32Array, width: number, height: number): Mask {
  const data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) {
    const value = logits[i] ?? 0
    const probability = 1 / (1 + Math.exp(-value))
    data[i] = Math.round(Math.max(0, Math.min(1, probability)) * 255)
  }
  return { data, width, height }
}

/** Run the model on one picture and return its soft mask. */
export async function segment(bytes: Uint8Array, source: CanvasImageSource): Promise<Mask> {
  const session = await loadSession(bytes)
  const side = MODEL_INPUT_SIDE
  const input = new ort.Tensor('float32', toModelInput(source, side), [1, 3, side, side])
  const inputName = session.inputNames[0] ?? 'pixel_values'
  const outputName = session.outputNames[0] ?? 'logits'
  const result = await session.run({ [inputName]: input })
  const tensor = result[outputName]
  if (!tensor) throw new Error('the model returned no mask')
  const shape = tensor.dims
  const width = (shape[shape.length - 1] as number) ?? side
  const height = (shape[shape.length - 2] as number) ?? side
  return logitsToMask(tensor.data as Float32Array, width, height)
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
