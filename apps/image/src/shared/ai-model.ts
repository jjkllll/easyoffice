/**
 * The local background-removal model, and where its weights come from.
 *
 * Weights are not shipped: the panel offers a download and the file lands in the
 * app's user-data folder. Two hosts serve identical bytes — the domestic mirror
 * and HuggingFace — and the mirror is tried first when it answers, which is what
 * a user in China needs (huggingface.co is frequently unreachable there).
 *
 * One general-purpose model on purpose: U2Net portable (320², 4.4 MB) removes
 * people AND products on a CPU-only machine in about a second. The older split
 * (MODNet 512 portrait-only + BiRefNet 1024 needing ~2 GB) gave two models that
 * were slow or useless for half the pictures, and a 1024 graph cannot run in the
 * renderer's wasm heap at all.
 */

/**
 * What a local model is for. Only matting runs today; the image-generation kind is
 * reserved so the region generator (draw a box, generate inside it) can plug in
 * without changing this registry or its callers.
 */
export type ModelKind = 'matte' | 'imageGen'

export interface ModelSpec {
  id: ModelId
  kind: ModelKind
  /** false = listed for the roadmap but not offered yet (no download, no run) */
  available: boolean
  label: string
  /** one line for the panel */
  note: string
  repo: string
  file: string
  /** a much smaller file means a failed download */
  minBytes: number
  /** the network runs on a square input of this side */
  inputSide: number
  /** normalization the export was trained with */
  mean: readonly [number, number, number]
  std: readonly [number, number, number]
  /**
   * Some exports end in a sigmoid and already output 0..1; BiRefNet exports raw
   * logits. Applying sigmoid twice washes the mask out, so the spec says which.
   */
  outputIsProbability: boolean
  /** Expected sha256 of the weight, when the upstream file is pinned */
  sha256?: string
  /**
   * A fast domestic copy: an npm tarball that contains the same weight file.
   * Measured on a domestic line: ~2 MB/s from registry.npmmirror.com against
   * ~0.2 MB/s from hf-mirror.com and ~0.02 MB/s from huggingface.co.
   */
  npmTarball?: { url: string; member: string }
}

export type ModelId = 'u2netp' | 'sd-turbo-lite'

export const MODELS: readonly ModelSpec[] = [
  {
    id: 'u2netp',
    kind: 'matte',
    available: true,
    label: '通用抠图 U2Net 便携版（4.4 MB）',
    note: '人物和物体都能抠，320 输入，CPU 几秒完成',
    repo: 'Heliosoph/u2net-onnx',
    file: 'u2netp.onnx',
    minBytes: 3 * 1024 * 1024,
    // sha256 of u2netp.onnx on HF/Heliosoph-u2net-onnx
    sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
    npmTarball: {
      url: 'https://registry.npmmirror.com/@rmbg/model-u2netp/-/model-u2netp-0.0.1.tgz',
      member: 'package/u2netp.onnx',
    },
    inputSide: 320,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    outputIsProbability: true,
  },
]

/**
 * Reserved: the model the "draw a box, generate inside it" feature will use.
 * Listed so the UI can show what is coming and the region command can report why
 * it is unavailable, but never downloaded or run by this build.
 */
export const IMAGE_GEN_PLACEHOLDER: ModelSpec = {
  id: 'sd-turbo-lite',
  kind: 'imageGen',
  available: false,
  label: '本地生图（预留）',
  note: '框选区域内生成图片：接口已预留，模型尚未接入',
  repo: 'easyoffice/image-gen-placeholder',
  file: 'model.onnx',
  minBytes: 0,
  inputSide: 512,
  mean: [0.5, 0.5, 0.5],
  std: [0.5, 0.5, 0.5],
  outputIsProbability: false,
}

/** The models this build can actually download and run. */
export function availableModels(): ModelSpec[] {
  return MODELS.filter((model) => model.available)
}

/** The model a fresh install offers: the one that runs everywhere. */
export const DEFAULT_MODEL_ID: ModelId = 'u2netp'

export function modelById(id: string): ModelSpec {
  return MODELS.find((model) => model.id === id) ?? MODELS[0]!
}

export interface ModelHost {
  id: 'mirror' | 'huggingface'
  /** the site root, no trailing slash */
  root: string
  label: string
}

/** Domestic mirror first, then the origin: both serve identical bytes. */
export const MODEL_HOSTS: readonly ModelHost[] = [
  { id: 'mirror', root: 'https://hf-mirror.com', label: '国内镜像' },
  { id: 'huggingface', root: 'https://huggingface.co', label: 'HuggingFace' },
]

/** The direct download URL of one model's weight on one host. */
export function modelUrl(host: ModelHost, model: ModelSpec): string {
  return host.root + '/' + model.repo + '/resolve/main/' + model.file
}

/**
 * Which host to download from. A reachable mirror wins — it is the faster and the
 * only workable option behind the GFW — and HuggingFace is the fallback.
 */
export function pickModelHost(reachable: Record<ModelHost['id'], boolean>): ModelHost {
  return MODEL_HOSTS.find((host) => reachable[host.id]) ?? MODEL_HOSTS[MODEL_HOSTS.length - 1]!
}

/** A downloaded file we are willing to load: big enough, and an ONNX protobuf. */
export function isUsableModel(bytes: Uint8Array, model: ModelSpec): boolean {
  if (bytes.length < model.minBytes) return false
  // an ONNX file is a protobuf: its first field is usually 0x08 (ir_version).
  // A "404: Not Found" body or an HTML error page fails this cheap check.
  return bytes[0] === 0x08 || bytes[0] === 0x0a
}

/** `213589000` -> `204 MB` */
export function formatModelSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}
