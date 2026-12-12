/**
 * AI background removal: BiRefNet lite, run locally with onnxruntime-web.
 *
 * The weight lives in the user-data folder (downloaded from the panel), so this
 * module is only ever called once a model exists. Everything is plain
 * preprocess → session → postprocess; there is no server in the loop.
 */
// webgpu + wasm in one bundle: the GPU backend is what makes a 1024² BiRefNet
// affordable (activations live in GPU memory), and wasm stays as the fallback
import * as ort from 'onnxruntime-web/webgpu'
import { modelById, type ModelSpec } from '../../shared/ai-model'


/** one session per model id: switching models must not reuse the other graph */
const sessions = new Map<string, Promise<ort.InferenceSession>>()
/** which backend the session ended up on: the panel shows it */
let activeBackend = '未加载'
export function backendInUse(): string {
  return activeBackend
}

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
export function loadSession(bytes: Uint8Array, modelId: string): Promise<ort.InferenceSession> {
  const existing = sessions.get(modelId)
  if (existing) return existing
  {
    configureRuntime()
    const options = {
      graphOptimizationLevel: 'all' as const,
      // the arena/pattern allocators reserve extra pools; at 1024² that is the
      // difference between running and aborting on an 8 GB machine
      enableMemPattern: false,
      enableCpuMemArena: false,
    }
    const created = (async () => {
      // GPU first: a 1024² network does not fit in a wasm heap on a memory-tight
      // machine, but the same activations are ordinary GPU memory
      try {
        const session = await ort.InferenceSession.create(bytes, {
          ...options,
          executionProviders: ['webgpu'],
        })
        activeBackend = 'WebGPU'
        return session
      } catch (gpuError) {
        console.warn('[ai-cutout] webgpu unavailable, falling back to wasm', gpuError)
      }
      const session = await ort.InferenceSession.create(bytes, {
        ...options,
        executionProviders: ['wasm'],
      })
      activeBackend = 'WASM'
      return session
    })().catch((error) => {
      sessions.delete(modelId)
      throw error
    })
    sessions.set(modelId, created)
    return created
  }
}

/** Forget the loaded sessions (after a model is deleted or replaced). */
export function resetSession(): void {
  sessions.clear()
  activeBackend = '未加载'
}

export interface Mask {
  /** 0 = background, 255 = keep; sampled bilinearly when applied */
  data: Uint8Array
  width: number
  height: number
}

/** Resize the picture to the model's input and lay it out as NCHW, normalized. */
export function toModelInput(
  source: CanvasImageSource,
  model: ModelSpec,
  side = model.inputSide,
): Float32Array {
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
  const [m0, m1, m2] = model.mean
  const [s0, s1, s2] = model.std
  for (let i = 0; i < plane; i++) {
    out[i] = ((data[i * 4] ?? 0) / 255 - m0) / s0
    out[plane + i] = ((data[i * 4 + 1] ?? 0) / 255 - m1) / s1
    out[2 * plane + i] = ((data[i * 4 + 2] ?? 0) / 255 - m2) / s2
  }
  return out
}

/**
 * Model output -> 0..255 mask. `probability` says the export already ends in a
 * sigmoid (MODNet does); BiRefNet emits logits and needs one applied here.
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

/** Run one model on one picture and return its soft mask. */
export async function segment(
  bytes: Uint8Array,
  source: CanvasImageSource,
  modelId = 'birefnet-lite',
): Promise<Mask> {
  const session = await loadSession(bytes, modelId)
  const model = modelById(modelId)
  const side = model.inputSide
  const input = new ort.Tensor('float32', toModelInput(source, model, side), [1, 3, side, side])
  const inputName = session.inputNames[0] ?? 'pixel_values'
  const outputName = session.outputNames[0] ?? 'logits'
  const result = await session.run({ [inputName]: input })
  const tensor = result[outputName]
  if (!tensor) throw new Error('the model returned no mask')
  const shape = tensor.dims
  const width = (shape[shape.length - 1] as number) ?? side
  const height = (shape[shape.length - 2] as number) ?? side
  return outputToMask(tensor.data as Float32Array, width, height, model.outputIsProbability)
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