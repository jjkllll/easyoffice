import type {
  MachineProfile,
  ModelSpec,
  SourceProbe,
} from '@easyoffice/local-models'
import type {
  LocalVideoDownloadProgress,
  LocalVideoGenerateRequest,
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoSelfCheck,
  LocalVideoState,
} from '../../shared/local-video-api'
import type {
  ImageTextDecoderProgress,
  ImageTextDecoderState,
} from '../../shared/image-text-decoder-api'

/** Structural bridge to the shell main process (`window.localModels`). */
export interface LocalModelsApi {
  machine(): Promise<MachineProfile>
  reprobe(): Promise<MachineProfile>
  installed(): Promise<
    Array<{
      id: string
      label: string
      sizeGB: number
      decisionCapable?: boolean
      imported?: boolean
      paramsB?: number
      quantization?: string
      contextTokens?: number
      toolCalling?: boolean
    }>
  >
  probeSources(modelId?: string): Promise<SourceProbe>
  download(modelId: string, source?: string, mirrorBase?: string): Promise<{ ok: boolean }>
  cancelDownload(modelId?: string): Promise<void>
  remove(modelId: string): Promise<void>
  measured(): Promise<Record<string, number>>
  importModels(role?: 'chat' | 'decision'): Promise<{
    imported: string[]
    errors: Array<{ file: string; error: string }>
  }>
  active(): Promise<string>
  setActive(modelId: string): Promise<string>
  autoStart(): Promise<boolean>
  setAutoStart(enabled: boolean): Promise<boolean>
  decisionAutoStart(): Promise<boolean>
  setDecisionAutoStart(enabled: boolean): Promise<boolean>
  parallel(): Promise<number>
  setParallel(slots: number): Promise<number>
  onProgress(handler: (event: DownloadProgressEvent) => void): () => void
  runtimeStatus(): Promise<RuntimeStatus>
  /** the context window each catalog model will start at on this machine */
  windows(): Promise<Record<string, number>>
  setRuntimeConfig(input: { execPath?: string; port?: number }): Promise<RuntimeStatus>
  startRuntime(input: {
    modelId: string
    /** chat and decision are separate slots; default chat */
    role?: 'chat' | 'decision'
    context?: number
    threads?: number
    gpuLayers?: number
  }): Promise<{
    baseUrl: string
    apiKey: string
    alias: string
    context: number
    role: 'chat' | 'decision'
    evicted?: 'chat' | 'decision'
  }>
  stopRuntime(role?: 'chat' | 'decision'): Promise<void>
  runtimeLog(): Promise<string[]>
  endpoint(): Promise<{
    baseUrl: string
    apiKey: string
    model: string
    running: boolean
    context?: number | null
  }>
  test(input: {
    modelId: string
    context?: number
    role?: 'chat' | 'decision'
    message?: string
  }): Promise<{
    ok: boolean
    stages: Array<{ stage: 'runtime' | 'connect' | 'chat'; ok: boolean; detail: string }>
    reply?: string
    decision?: {
      ok: boolean
      detail: string
      elapsedMs: number
      answers?: Record<
        string,
        {
          choice?: string
          probabilities?: Record<string, number>
          confidence?: number
          noul?: number
        }
      >
      usage?: { input_tokens?: number; output_tokens?: number }
    }
  }>
  openModels(): Promise<void>
  modelsDir(): Promise<string>
  pickModelsDir(): Promise<{ ok: boolean; dir?: string; oldModels?: number; oldRoot?: string }>
  downloadState(): Promise<{
    modelId: string
    phase: string
    received: number
    total: number
  } | null>
  modelCatalog(): Promise<AgentModelCatalog>
  imageDownloadState(): Promise<(ImageModelProgress & { active: boolean; error?: string }) | null>
  imageRuntimeStatus(): Promise<ImageRuntimeStatus>
  imageRuntimeProbe(): Promise<ImageRuntimeStatus>
  startImageRuntime(modelId?: string): Promise<ImageRuntimeStatus>
  stopImageRuntime(): Promise<ImageRuntimeStatus>
  fetchImageRuntime(variant?: 'cuda'): Promise<ImageRuntimeStatus>
  onImageRuntimeChanged(handler: () => void): () => void
  onImageRuntimeProgress(handler: (event: RuntimeFetchProgress) => void): () => void
  imageModels(): Promise<ImageModelState[]>
  imageTextDecoders(): Promise<ImageTextDecoderState[]>
  downloadImageTextDecoder(modelId: string): Promise<ImageTextDecoderState[]>
  cancelImageTextDecoder(modelId: string): Promise<void>
  importImageTextDecoder(): Promise<ImageTextDecoderState[]>
  removeImageTextDecoder(modelId: string): Promise<ImageTextDecoderState[]>
  onImageTextDecoderProgress(handler: (progress: ImageTextDecoderProgress) => void): () => void
  imageActiveConfig(): Promise<ImageActiveConfig>
  setImageDefaultModel(modelId: string): Promise<string>
  setImageAutoStart(enabled: boolean): Promise<boolean>
  lanState(): Promise<LanShareState>
  setLanSetting(key: keyof LanShareConfig, value: boolean): Promise<LanShareState>
  onLanChanged(handler: (state: LanShareState) => void): () => void
  downloadImageModel(modelId: string): Promise<ImageModelState[]>
  cancelImageModel(modelId: string): Promise<void>
  removeImageModel(modelId: string): Promise<ImageModelState[]>
  importImageModel(): Promise<ImageModelState[]>
  testGenerateImage(request: ImageTestGenerateRequest): Promise<ImageTestGenerateResult>
  testCancelImageGenerate(): Promise<void>
  videoState(): Promise<LocalVideoState>
  setVideoRecipe(recipe: string): Promise<LocalVideoState>
  selectVideoComponent(slotId: string, fileId: string): Promise<LocalVideoState>
  resetRecommendedVideoConfig(): Promise<LocalVideoState>
  importVideoComponent(slotId: string): Promise<LocalVideoState>
  removeVideoFile(fileId: string): Promise<LocalVideoState>
  importVideoLora(): Promise<LocalVideoState>
  removeVideoLora(id: string): Promise<LocalVideoState>
  downloadVideoComponent(slotId: string, componentId: string): Promise<LocalVideoState>
  downloadRecommendedVideo(): Promise<LocalVideoState>
  cancelVideoDownload(): Promise<void>
  videoRuntimeStart(): Promise<LocalVideoState>
  videoRuntimeStop(): Promise<LocalVideoState>
  videoSelfCheck(): Promise<LocalVideoSelfCheck>
  testPickVideoImage(): Promise<{ name: string; dataUrl: string } | null>
  testGenerateVideo(request: LocalVideoGenerateRequest): Promise<LocalVideoGenerateResult>
  testCancelVideoGenerate(): Promise<void>
  testSaveVideo(payload: { dataUrl: string; name?: string }): Promise<string | null>
  onVideoChanged(handler: () => void): () => void
  onVideoProgress(handler: (progress: LocalVideoJobProgress) => void): () => void
  onVideoDownloadProgress(handler: (progress: LocalVideoDownloadProgress) => void): () => void
  catalog(): Promise<{
    updatedAt: string
    llm: ModelSpec[]
    decision: ModelSpec[]
  }>
  refreshCatalog(): Promise<{
    updatedAt: string
    counts: { llm: number; decision: number; voice: number; image: number }
    llm: ModelSpec[]
    decision: ModelSpec[]
  }>
  onImageModelProgress(handler: (event: ImageModelProgress) => void): () => void
}

export interface RuntimeFetchProgress {
  phase: 'downloading' | 'verifying' | 'extracting' | 'done' | 'error'
  received: number
  total: number
  error?: string
}

export interface AgentModelUrls {
  cn1: string
  cn2: string
  intl1: string
  intl2: string
}

export interface AgentFlatCatalogModel {
  id: string
  name: string
  sizeGB: number
  description: string
  urls: AgentModelUrls
  paramsB?: number
  quantization?: string
  contextTokens?: number
  toolCalling?: boolean
  license?: string
  role?: string
  api?: string
  structuredOutput?: boolean
  installable?: boolean
  note?: string
  languages?: string[]
  streaming?: boolean
  family?: string
  runtime?: string
  archiveBytes?: number | null
}

export interface AgentImageCatalogFile {
  path: string
  role: string
  sizeBytes: number
  sizeGB: number
  sha256: string
  urls: AgentModelUrls
}

export interface AgentImageCatalogModel {
  id: string
  name: string
  sizeGB: number
  description: string
  files: AgentImageCatalogFile[]
}

export interface AgentModelCatalog {
  source: 'cloud-cache' | 'builtin'
  updatedAt: string
  llm: AgentFlatCatalogModel[]
  decision: AgentFlatCatalogModel[]
  voice: AgentFlatCatalogModel[]
  image: AgentImageCatalogModel[]
}

export interface LanShareConfig {
  llmShare: boolean
  llmDiscover: boolean
  imageShare: boolean
  imageDiscover: boolean
}

export interface LanDiscoveredLlm {
  id: string
  name: string
  host: string
  ip: string
  port: number
  modelId: string
  alias: string
  apiKey: string
  context?: number
}

export interface LanDiscoveredImage {
  id: string
  name: string
  host: string
  ip: string
  port: number
  modelId: string
  label: string
}

export interface LanShareState {
  config: LanShareConfig
  discovered: { llm: LanDiscoveredLlm[]; image: LanDiscoveredImage[] }
  addresses: string[]
  own: {
    llm: { port: number; modelId: string; alias: string } | null
    image: { port: number; modelId: string } | null
  }
}

export interface ImageActiveConfig {
  modelId: string
  autoStart: boolean
}

export interface ImageModelState {
  id: string
  label: string
  note: string
  installed: boolean
  sizeBytes: number
  filesDone: number
  filesTotal: number
  imported?: boolean
  hasTextDecoder: boolean
  /** built-in standalone text decoder paired with this model's llm file */
  textDecoderId?: string
  textDecoderLabel?: string
}

export interface ImageTestGenerateRequest {
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  steps?: number
  seed?: number
  modelId?: string
  referenceImage?: string
  referenceStrength?: number
  textDecoderId?: string
}

export interface ImageTestGenerateResult {
  dataUrl: string
  width: number
  height: number
  modelId: string
}

export interface ImageModelProgress {
  modelId: string
  phase: 'download' | 'verifying' | 'done' | 'error' | 'cancelled'
  received: number
  total: number
  file?: string
  error?: string
}

export interface ImageRuntimeStatus {
  available: boolean
  path: string
  source: 'bundled' | 'user' | 'missing'
  version: string
  /** backend that will be used when starting (or is running) */
  backend: 'cuda' | 'vulkan' | 'cpu'
  devices: Array<{ kind: string; description: string }>
  gpuDevice: string | null
  running: boolean
  port: number
  logTail: string[]
  modelsDir: string
  /** loaded model id, null when started bare */
  modelId: string | null
  canDownload: boolean
  /** optional CUDA package matches this GPU/driver; hide the button when false */
  canDownloadCuda: boolean
  cudaInstalled: boolean
  cudaSizeBytes: number
}

export interface RuntimeStatus {
  source: 'bundled' | 'custom' | 'missing'
  path: string
  version: string | null
  running: boolean
  port: number
  modelId: string | null
  /** context window the running server was started with; null when stopped */
  context: number | null
  /** which slot is running, when one is */
  role?: 'chat' | 'decision' | null
  /** every slot that is up right now (chat and decision can both be) */
  roles?: Array<'chat' | 'decision'>
  logTail: string[]
}

export interface DownloadProgressEvent {
  modelId: string
  phase: 'resolving' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error'
  received: number
  total: number
  error?: string
  /** why it failed, so the dialog can offer the right remedy */
  errorCode?: 'disk' | 'checksum' | 'network' | 'unknown'
}

export function localModelsApi(): LocalModelsApi | undefined {
  return (globalThis as { localModels?: LocalModelsApi }).localModels
}
