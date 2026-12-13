/**
 * The local background-removal models, and where their weights come from.
 *
 * Weights are not shipped: the panel offers a download and the files land in the
 * app's user-data folder. Two hosts serve identical bytes — the domestic mirror
 * and HuggingFace — and the mirror is tried first when it answers, which is what
 * a user in China needs (huggingface.co is frequently unreachable there).
 *
 * Two models, because the machines differ: BiRefNet at 1024² needs ~2 GB of
 * activations (a GPU, or a lot of free RAM), while MODNet at 512² runs in a few
 * hundred MB and works on an 8 GB laptop with an integrated GPU.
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
}

export type ModelId = 'modnet-lite' | 'birefnet-lite' | 'sd-turbo-lite'

export const MODELS: readonly ModelSpec[] = [
  {
    id: 'modnet-lite',
    kind: 'matte',
    available: true,
    label: 'MODNet 轻量（6 MB）',
    note: '任何人都能跑：512 输入，内存占用小，适合人像/主体抠图',
    repo: 'Xenova/modnet',
    file: 'onnx/model_quantized.onnx',
    minBytes: 3 * 1024 * 1024,
    inputSide: 512,
    mean: [0.5, 0.5, 0.5],
    std: [0.5, 0.5, 0.5],
    outputIsProbability: true,
  },
  {
    id: 'birefnet-lite',
    kind: 'matte',
    available: true,
    label: 'BiRefNet lite 高质量（214 MB）',
    note: '边缘更准，但 1024 输入需要显存或约 2 GB 空闲内存',
    repo: 'onnx-community/BiRefNet_lite-ONNX',
    file: 'onnx/model.onnx',
    minBytes: 150 * 1024 * 1024,
    inputSide: 1024,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    outputIsProbability: false,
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
export const DEFAULT_MODEL_ID: ModelId = 'modnet-lite'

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
