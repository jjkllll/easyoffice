/**
 * Shared vocabulary for every local model kind. The four kinds (llm, asr,
 * matting, image) all read the same machine profile and the same budget helper,
 * so "your machine can run X" never contradicts itself between pages.
 */

export type ModelKind = 'llm' | 'asr' | 'matting' | 'image'

export interface EmbeddingModelMeta {
  /** output dimension the model produces at its full width */
  dims: number
  /** llama-server --pooling value for this model */
  pooling: 'none' | 'mean' | 'cls' | 'last' | 'rank'
  /** prepended to search queries (instruction-aware models, e.g. Qwen3-Embedding) */
  queryPrefix?: string
  /** prepended to indexed document text (usually empty) */
  docPrefix?: string
}

export interface GpuInfo {
  /** vendor label as reported ("NVIDIA GeForce RTX 4060") */
  name: string
  vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'unknown'
  /** dedicated VRAM in GB, or unified memory for Apple */
  memoryGB: number
  /** Apple Silicon shares system RAM with the GPU */
  unified: boolean
}

export interface MachineProfile {
  os: string
  arch: string
  cpu: { model: string; physicalCores: number; logicalCores: number }
  memoryGB: number
  gpus: GpuInfo[]
  /** free space on the volume that holds the model folder, GB */
  diskFreeGB?: number
  probedAt: string
}

/** One downloadable model, described independently of any runtime. */
export interface ModelSpec {
  id: string
  kind: ModelKind
  label: string
  /** parameter count in billions */
  paramsB: number
  quantization: string
  /** weight size on disk, GB */
  weightGB: number
  /** trained/default context the runtime may open */
  contextTokens: number
  /** the model can emit tool calls (a hard requirement for agent work) */
  toolCalling: boolean
  /** Apache-2.0 and friends; null when the catalogue entry has no SPDX id */
  license: string | null
  /** what the model is for; decision models are chosen for latency, not knowledge */
  role?: 'chat' | 'decision' | 'embedding'
  /** can it emit a stable JSON/typed answer (decision work) */
  structuredOutput?: boolean
  /**
   * Which server API drives it: a normal chat model answers /v1/chat/completions,
   * a TypeSafe/System One decision model answers /v1/systemone with typed
   * questions and probabilities (kev, laya, lev, openjev, julia-1), and an
   * embedding model answers /v1/embeddings.
   */
  api?: 'chat' | 'systemone' | 'embeddings'
  /**
   * Embedding models only: pooling mode and the text prefixes the model expects.
   * Kept beside the weights so a vector is reproducible from the catalogue entry.
   */
  embedding?: EmbeddingModelMeta
  /**
   * False when the artifact cannot be fetched and run as-is (a LoRA adapter, a
   * head, a repo without GGUF). The UI then explains instead of downloading.
   */
  installable?: boolean
  /** one line the settings page shows under the row */
  note?: string
  /** where the weights live on each source; the catalogue never stores full URLs */
  sources: ModelSources
  /** optional integrity digests per file, when the publisher provides them */
  digests?: Record<string, string>
}

/**
 * Repository + file names, per source. A mirror reuses the HuggingFace paths.
 * `huggingface` is optional: some models are published on ModelScope only.
 */
export interface ModelSources {
  huggingface?: { repo: string; files: string[] }
  modelscope?: { repo: string; files: string[] }
}

export type DownloadSource = 'auto' | 'modelscope' | 'huggingface' | 'mirror'

export interface SourceProbe {
  /** milliseconds to first byte, null when unreachable */
  modelscope: number | null
  huggingface: number | null
}

export interface SourceStatus {
  source: DownloadSource
  /** milliseconds, null when unreachable */
  latencyMs: number | null
}

export type SpeedClass = 'fast' | 'usable' | 'slow' | 'unusable'
export type FitVerdict = 'fits' | 'partial' | 'too-big'

export interface ModelAssessment {
  spec: ModelSpec
  verdict: FitVerdict
  /** estimated decode speed, tokens/second */
  estimatedTokPerSec: number
  speedClass: SpeedClass
  /** bytes the runtime needs: weights + KV + overhead, GB */
  budgetGB: number
  /** the machine budget the comparison used, GB */
  availableGB: number
  /** why it landed here, as stable codes the UI localizes */
  reasons: RecommendationReason[]
}

export type RecommendationReason =
  | 'fits-vram'
  | 'fits-partial-offload'
  | 'fits-cpu-only'
  | 'too-big-for-memory'
  | 'no-gpu-slow'
  | 'context-too-small'
  | 'no-tool-calling'

export interface Recommendation {
  machine: MachineProfile
  /** best pick: first usable entry, highest quality within acceptable speed */
  primary: ModelAssessment | null
  alternatives: ModelAssessment[]
  /** everything that cannot run acceptably, folded away in the UI */
  rejected: ModelAssessment[]
}
