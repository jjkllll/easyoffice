export type VideoRecipeId = 'minimax-h3-fl2va' | 'minimax-h3-ref2va'

export type VideoSlotId =
  'diffusion_model' | 'llm' | 'llm_vision' | 'embeddings_connectors' | 'vae' | 'tae' | 'audio_vae'

export interface LocalVideoComponentFile {
  /** catalog component id, e.g. diffusion_model:fl2va-q4 */
  componentId?: string
  /** relative file id under the video model root, e.g. diffusion_models/x.gguf */
  id: string
  slotId: VideoSlotId
  label: string
  category: string
  fileName: string
  sizeBytes: number
  /** catalog file: remote repo/path/hash; local file: absent */
  repo?: string
  remotePath?: string
  sha256?: string
  source: 'catalog' | 'local'
  recommended?: boolean
  installed: boolean
}

export interface LocalVideoSlotState {
  id: VideoSlotId
  label: string
  description: string
  required: boolean
  categories: string[]
  selectedFileId: string | null
  selectedLabel: string | null
  selectedInstalled: boolean
  files: LocalVideoComponentFile[]
}

export interface LocalVideoLora {
  id: string
  name: string
  fileName: string
  sizeBytes: number
}

export interface LocalVideoRuntimeStatus {
  available: boolean
  path: string
  source: 'bundled' | 'user' | 'missing'
  version: string
  backend: 'cuda' | 'vulkan' | 'cpu'
  devices: Array<{ kind: string; description: string }>
  gpuDevice: string | null
  running: boolean
  port: number
  logTail: string[]
  /** true/false after a self check or a running runtime probed recipes; null before that */
  recipeSupported: boolean | null
  /** H3 recipes reported by the runtime when known */
  recipes: string[]
}

export interface LocalVideoRecommended {
  recipe: VideoRecipeId
  slots: Partial<Record<VideoSlotId, string>>
  totalBytes: number
}

export interface LocalVideoState {
  modelsRoot: string
  config: {
    recipe: VideoRecipeId
    slots: Partial<Record<VideoSlotId, string>>
  }
  recipes: Array<{ id: VideoRecipeId; name: string; description: string }>
  slots: LocalVideoSlotState[]
  loras: LocalVideoLora[]
  ready: boolean
  missing: string[]
  runtime: LocalVideoRuntimeStatus
  recommended: LocalVideoRecommended
}

export interface LocalVideoDownloadProgress {
  slotId?: VideoSlotId
  componentId?: string
  fileName?: string
  phase: 'resolving' | 'download' | 'verifying' | 'done' | 'error' | 'cancelled'
  received: number
  total: number
  error?: string
}

export interface LocalVideoLoraSelection {
  id: string
  multiplier: number
}

export interface LocalVideoGenerateRequest {
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  videoFrames: number
  fps: number
  steps?: number
  seed?: number
  /** FL2VA conditioning; not combinable with refImages */
  initImage?: string
  endImage?: string
  /** Ref2VA reference images */
  refImages?: string[]
  loras?: LocalVideoLoraSelection[]
  outputFormat?: 'webm' | 'webp' | 'avi' | 'mp4'
}

export interface LocalVideoGenerateResult {
  dataUrl: string
  mimeType: string
  outputFormat: string
  fps: number
  frameCount: number
}

export interface LocalVideoJobProgress {
  phase: 'running' | 'done' | 'error' | 'cancelled'
  stage?: string
  detail?: string
  completed?: number | null
  total?: number | null
  elapsedMs?: number
  message?: string
}

export interface LocalVideoSelfCheck {
  ok: boolean
  checks: Array<{ id: string; label: string; ok: boolean; detail: string }>
  runtime: LocalVideoRuntimeStatus
}
