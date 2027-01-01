import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  LocalVideoGenerateRequest,
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoState,
} from '../../../shell/src/shared/local-video-api'
import type { ImageTextDecoderState } from '../../../shell/src/shared/image-text-decoder-api'

export interface AiModelStatus {
  id: string
  downloaded: boolean
  bytes: number
  size: string
  path: string
  bundled?: boolean
}

export interface AiModelProgress {
  id?: string
  received: number
  total: number
  host?: string
  done?: boolean
}

export interface LocalImageModelState {
  id: string
  label: string
  note: string
  installed: boolean
  sizeBytes: number
  filesDone: number
  filesTotal: number
  imported?: boolean
  hasTextDecoder?: boolean
}

export interface LocalImageRuntimeStatus {
  available: boolean
  running: boolean
  backend: 'vulkan' | 'cpu'
  gpuDevice: string | null
  modelId: string | null
  devices: Array<{ kind: string; description: string }>
}

export interface LanImagePeer {
  id: string
  name: string
  host: string
  ip: string
  port: number
  modelId: string
  label: string
}

export interface LocalImageGenerateRequest {
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  steps?: number
  seed?: number
  modelId?: string
  /** optional reference image as a data URL; switches generation to img2img */
  referenceImage?: string
  /** 0..1 img2img denoising strength; lower keeps the reference closer */
  referenceStrength?: number
  /** optional standalone text decoder model id */
  textDecoderId?: string
}

export interface LocalImageGenerateResult {
  dataUrl: string
  width: number
  height: number
  modelId: string
}

export interface ApiImageModelOption {
  id: string
  label: string
  source: 'byok' | 'server'
  provider: string
  model: string
}

export interface ApiImageGenerateRequest {
  prompt: string
  modelId: string
  referenceImage?: string
  /** multiple reference images (data URLs) */
  referenceImages?: string[]
  aspectRatio?: string
  resolution?: number
}

export interface ApiImageGenerateResult {
  dataUrl: string
  modelId: string
}

export interface OpenedImage {
  path: string
  name: string
  mime: string
  dataUrl: string
  size: number
}

contextBridge.exposeInMainWorld('imageApi', {
  openDialog: (): Promise<OpenedImage | null> => ipcRenderer.invoke('image:open-dialog'),
  read: (path: string): Promise<OpenedImage | null> => ipcRenderer.invoke('image:read', path),
  save: (payload: {
    data: Uint8Array
    format: string
    name?: string
  }): Promise<{ path: string; size: number } | null> =>
    ipcRenderer.invoke('image:save', {
      data: payload.data,
      format: payload.format,
      name: payload.name,
    }),
  batchPick: (): Promise<string[]> => ipcRenderer.invoke('image:batch-pick'),
  batchDir: (): Promise<string | null> => ipcRenderer.invoke('image:batch-dir'),
  batchSave: (payload: {
    dir: string
    name: string
    data: Uint8Array
  }): Promise<{ path: string; size: number } | null> =>
    ipcRenderer.invoke('image:batch-save', payload),
  print: (): Promise<boolean> => ipcRenderer.invoke('image:print'),

  // ---- unsaved edits: the flag the close prompt reads, plus a recovery copy ----
  setDirty: (dirty: boolean): Promise<boolean> => ipcRenderer.invoke('image:set-dirty', dirty),
  /** the close prompt's "Export…" branch: export, then report whether it landed */
  onCloseExportRequest: (handler: () => void): (() => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('image:close-export-request', listener)
    return () => ipcRenderer.removeListener('image:close-export-request', listener)
  },
  closeExportResult: (ok: boolean): Promise<boolean> =>
    ipcRenderer.invoke('image:close-export-result', ok),
  writeRecovery: (payload: {
    ops: unknown[]
    sourceDataUrl?: string
    name?: string
  }): Promise<boolean> => ipcRenderer.invoke('image:write-recovery', payload),
  readRecovery: (): Promise<{ ops: unknown[]; sourceDataUrl?: string; name?: string } | null> =>
    ipcRenderer.invoke('image:read-recovery'),
  clearRecovery: (): Promise<boolean> => ipcRenderer.invoke('image:clear-recovery'),

  // ---- AI background removal: each model's weight is downloaded on demand ----
  aiModelStatus: (id?: string): Promise<AiModelStatus[]> =>
    ipcRenderer.invoke('image:ai-model-status', id),
  aiModelDelete: (id: string): Promise<AiModelStatus> =>
    ipcRenderer.invoke('image:ai-model-delete', id),
  aiModelBytes: (id: string): Promise<Uint8Array | null> =>
    ipcRenderer.invoke('image:ai-model-bytes', id),
  aiModelDownload: (
    id: string,
  ): Promise<{ ok: boolean; error?: string; downloaded?: boolean; size?: string }> =>
    ipcRenderer.invoke('image:ai-model-download', id),
  onAiModelProgress: (listener: (progress: AiModelProgress) => void): (() => void) => {
    const handler = (_event: unknown, progress: AiModelProgress): void => listener(progress)
    ipcRenderer.on('image:ai-model-progress', handler)
    return () => ipcRenderer.removeListener('image:ai-model-progress', handler)
  },
  /** a weight appeared or disappeared (also from the settings page) */
  /** CPU fallback: main runs the graph natively and returns the alpha mask */
  aiCutoutCpu: (payload: {
    modelId: string
    side: number
    rgba: Uint8Array
  }): Promise<{ mask: Uint8Array; side: number }> =>
    ipcRenderer.invoke('local-models:matting-infer', payload),
  /** stop a CPU matting run (the worker process is recycled) */
  aiCutoutCancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('local-models:matting-cancel'),
  onAiModelChanged: (listener: (id: string) => void): (() => void) => {
    const handler = (_event: unknown, id: string): void => listener(id)
    ipcRenderer.on('image:ai-model-changed', handler)
    return () => ipcRenderer.removeListener('image:ai-model-changed', handler)
  },
  /** a File dropped on the canvas -> its absolute path (sandboxed renderers get no .path) */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** the shell hands a file to a freshly opened tab */
  onOpenPath: (listener: (path: string) => void): (() => void) => {
    const handler = (_event: unknown, path: string): void => listener(path)
    ipcRenderer.on('image:open-path', handler)
    return () => ipcRenderer.removeListener('image:open-path', handler)
  },

  // ---- AI (the shell registers these channels once for every window type) ----
  getAiSettings: (): Promise<unknown> => ipcRenderer.invoke('ai:get-settings'),
  setAiSettings: (settings: unknown): Promise<void> =>
    ipcRenderer.invoke('ai:set-settings', settings) as Promise<void>,
  onAiSettingsChanged: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('ai:settings-changed', listener)
    return () => ipcRenderer.removeListener('ai:settings-changed', listener)
  },
  openAiModelSettings: (): Promise<void> =>
    ipcRenderer.invoke('ai:open-model-settings') as Promise<void>,
  openSkillsSettings: (): Promise<void> =>
    ipcRenderer.invoke('ai:open-skills-settings') as Promise<void>,
  openVideoModelSettings: (): Promise<void> =>
    ipcRenderer.invoke('ai:open-video-settings') as Promise<void>,
  skillsList: (): Promise<Array<{ name: string; description: string }>> =>
    ipcRenderer.invoke('ai:skills-list'),
  skillText: (name: string): Promise<string> => ipcRenderer.invoke('ai:skill-text', name),
  gskStatus: (): Promise<{ loggedIn?: boolean } | null> => ipcRenderer.invoke('ai:gsk-status'),
  getAiPanelPrefs: (): Promise<unknown> => ipcRenderer.invoke('app:get-ai-panel-prefs'),
  kbEmbedMemory: (texts: string[], kind: 'query' | 'doc') =>
    ipcRenderer.invoke('kb:embed-memory', { texts, kind }),
  setAiPanelPrefs: (patch: Record<string, unknown>): Promise<unknown> =>
    ipcRenderer.invoke('app:set-ai-panel-prefs', patch),
  onAiPanelPrefsChanged: (handler: (prefs: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, prefs: unknown) => handler(prefs)
    ipcRenderer.on('app:ai-panel-prefs-changed', listener)
    return () => ipcRenderer.removeListener('app:ai-panel-prefs-changed', listener)
  },
  /** Local image generation: only exposed to the image editor window. */
  localImageRuntimeStatus: (): Promise<LocalImageRuntimeStatus> =>
    ipcRenderer.invoke('local-image:status'),
  localImageModels: (): Promise<LocalImageModelState[]> => ipcRenderer.invoke('local-image:models'),
  localImageActiveConfig: (): Promise<{ modelId: string; autoStart: boolean }> =>
    ipcRenderer.invoke('local-image:active-config'),
  localImageLanModels: (): Promise<LanImagePeer[]> =>
    ipcRenderer.invoke('lan-models:image-discovered'),
  onLocalImageLanChanged: (handler: (models: LanImagePeer[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, models: LanImagePeer[]) => handler(models)
    ipcRenderer.on('lan-models:image-discovered-changed', listener)
    return () => ipcRenderer.removeListener('lan-models:image-discovered-changed', listener)
  },
  localImageGenerate: (request: LocalImageGenerateRequest): Promise<LocalImageGenerateResult> =>
    ipcRenderer.invoke('local-image:generate', request),
  localImageTextDecoders: (): Promise<ImageTextDecoderState[]> =>
    ipcRenderer.invoke('local-image:text-decoders'),
  localImageCancelGenerate: (): Promise<void> => ipcRenderer.invoke('local-image:generate-cancel'),
  localVideoState: (): Promise<LocalVideoState> => ipcRenderer.invoke('local-video:state'),
  localVideoGenerate: (request: LocalVideoGenerateRequest): Promise<LocalVideoGenerateResult> =>
    ipcRenderer.invoke('local-video:generate', request),
  localVideoCancelGenerate: (): Promise<void> => ipcRenderer.invoke('local-video:generate-cancel'),
  onLocalVideoProgress: (handler: (progress: LocalVideoJobProgress) => void): (() => void) => {
    const listener = (_event: unknown, progress: LocalVideoJobProgress): void => handler(progress)
    ipcRenderer.on('local-video:progress', listener)
    return () => ipcRenderer.removeListener('local-video:progress', listener)
  },
  onLocalVideoChanged: (handler: () => void): (() => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('local-video:changed', listener)
    return () => ipcRenderer.removeListener('local-video:changed', listener)
  },
  onLocalImageChanged: (handler: () => void): (() => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('local-image:changed', listener)
    return () => ipcRenderer.removeListener('local-image:changed', listener)
  },
  apiImageModels: (): Promise<ApiImageModelOption[]> =>
    ipcRenderer.invoke('local-image:api-models'),
  apiImageGenerate: (request: ApiImageGenerateRequest): Promise<ApiImageGenerateResult> =>
    ipcRenderer.invoke('local-image:api-generate', request),
  apiImageCancelGenerate: (): Promise<void> =>
    ipcRenderer.invoke('local-image:api-generate-cancel'),
  voiceTranscribe: (audio: unknown): Promise<unknown> =>
    ipcRenderer.invoke('home:voice-transcribe', audio),
  voiceStreamStart: (settings?: unknown): Promise<unknown> =>
    ipcRenderer.invoke('home:voice-stream-start', settings),
  voiceStreamPush: (sessionId: string, pcm: Float32Array, sampleRate: number): Promise<unknown> =>
    ipcRenderer.invoke('home:voice-stream-push', sessionId, pcm, sampleRate),
  voiceStreamStop: (sessionId: string): Promise<unknown> =>
    ipcRenderer.invoke('home:voice-stream-stop', sessionId),
  voiceStreamCancel: (sessionId: string): Promise<unknown> =>
    ipcRenderer.invoke('home:voice-stream-cancel', sessionId),
  aiStream: (request: unknown): Promise<void> => ipcRenderer.invoke('ai:stream', request),
  aiStreamCancel: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('ai:stream-cancel', requestId),
  onAiStream: (handler: (chunk: unknown) => void): (() => void) => {
    const listener = (_event: unknown, chunk: unknown): void => handler(chunk)
    ipcRenderer.on('ai:stream-chunk', listener)
    return () => ipcRenderer.removeListener('ai:stream-chunk', listener)
  },
})

contextBridge.exposeInMainWorld('projectApi', {
  resolveChat: (args: { filePath: string | null; tempChatId?: string }) =>
    ipcRenderer.invoke('project:resolveChat', args),
  appendChat: (args: unknown) => ipcRenderer.invoke('project:appendChat', args),
  loadChat: (args: { projectId: string; chatId: string; limit?: number }) =>
    ipcRenderer.invoke('project:loadChat', args),
})
contextBridge.exposeInMainWorld('localModels', {
  decisionReady: () => ipcRenderer.invoke('local-models:decision-ready'),
  route: (input: unknown) => ipcRenderer.invoke('local-models:route', input),
  cancelRoute: (requestId: string) => ipcRenderer.invoke('local-models:route-cancel', requestId),
  routeLog: () => ipcRenderer.invoke('local-models:route-log'),
})
