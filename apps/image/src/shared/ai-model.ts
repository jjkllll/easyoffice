/**
 * Where the AI background-removal model comes from, and which host to use.
 *
 * The weight is not shipped: the panel offers a download and the file lands in
 * the app's user-data folder. Two hosts serve the same bytes — the domestic
 * mirror and HuggingFace — and the mirror is tried first when it answers, which
 * is what a user in China needs (huggingface.co is frequently unreachable
 * there).
 */

/** The model: BiRefNet lite, fp32 ONNX (the wasm backend has no fp16 support). */
export const MODEL_REPO = 'onnx-community/BiRefNet_lite-ONNX'
export const MODEL_FILE = 'onnx/model.onnx'
/** the repository's own reported size; a much smaller file means a failed download */
export const MODEL_MIN_BYTES = 150 * 1024 * 1024
export const MODEL_EXPECTED_BYTES = 213_589_000
/** BiRefNet lite is exported at a fixed 1024×1024 input: 512 is rejected */
export const MODEL_INPUT_SIDE = 1024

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

/** The direct download URL of the weight on one host. */
export function modelUrl(host: ModelHost): string {
  return host.root + '/' + MODEL_REPO + '/resolve/main/' + MODEL_FILE
}

/**
 * Which host to download from. A reachable mirror wins — it is the faster and the
 * only workable option behind the GFW — and HuggingFace is the fallback.
 */
export function pickModelHost(reachable: Record<ModelHost['id'], boolean>): ModelHost {
  return MODEL_HOSTS.find((host) => reachable[host.id]) ?? MODEL_HOSTS[MODEL_HOSTS.length - 1]!
}

/** A downloaded file we are willing to load: big enough, and an ONNX protobuf. */
export function isUsableModel(bytes: Uint8Array): boolean {
  if (bytes.length < MODEL_MIN_BYTES) return false
  // an ONNX file is a protobuf: its first field is usually 0x08 (ir_version).
  // A "404: Not Found" body or an HTML error page fails this cheap check.
  return bytes[0] === 0x08 || bytes[0] === 0x0a
}

/** `213589000` -> `204 MB` */
export function formatModelSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}
