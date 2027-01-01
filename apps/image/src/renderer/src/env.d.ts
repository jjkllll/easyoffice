import type {
  AiModelProgress,
  AiModelStatus,
  ApiImageGenerateRequest,
  ApiImageGenerateResult,
  ApiImageModelOption,
  LocalImageGenerateRequest,
  LanImagePeer,
  LocalImageGenerateResult,
  LocalImageModelState,
  LocalImageRuntimeStatus,
  OpenedImage,
} from '../../preload'
import type {
  LocalVideoGenerateRequest,
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoState,
} from '../../../../shell/src/shared/local-video-api'
import type { ImageTextDecoderState } from '../../../../shell/src/shared/image-text-decoder-api'

declare global {
  interface Window {
    imageApi: {
      openDialog: () => Promise<OpenedImage | null>
      read: (path: string) => Promise<OpenedImage | null>
      save: (payload: {
        data: Uint8Array
        format: string
        name?: string
      }) => Promise<{ path: string; size: number } | null>
      batchPick: () => Promise<string[]>
      batchDir: () => Promise<string | null>
      batchSave: (payload: {
        dir: string
        name: string
        data: Uint8Array
      }) => Promise<{ path: string; size: number } | null>
      print: () => Promise<boolean>
      /** the close prompt reads this: edits not exported yet */
      setDirty: (dirty: boolean) => Promise<boolean>
      onCloseExportRequest: (handler: () => void) => () => void
      closeExportResult: (ok: boolean) => Promise<boolean>
      /** 30s snapshot of the ops stack; read back when a picture is reopened */
      writeRecovery: (payload: {
        ops: unknown[]
        sourceDataUrl?: string
        name?: string
      }) => Promise<boolean>
      readRecovery: () => Promise<{
        ops: unknown[]
        sourceDataUrl?: string
        name?: string
      } | null>
      clearRecovery: () => Promise<boolean>
      /** AI background-removal weights (downloaded on demand, one file per model) */
      aiModelStatus: (id?: string) => Promise<AiModelStatus[]>
      aiModelDelete: (id: string) => Promise<AiModelStatus>
      aiModelBytes: (id: string) => Promise<Uint8Array | null>
      /** CPU fallback through the main process (no GPU backend available) */
      aiCutoutCpu: (payload: {
        modelId: string
        side: number
        rgba: Uint8Array
      }) => Promise<{ mask: Uint8Array; side: number }>
      /** stop a CPU matting run */
      aiCutoutCancel: () => Promise<{ ok: boolean }>
      /** a weight appeared or disappeared: cached sessions must be dropped */
      onAiModelChanged: (handler: (id: string) => void) => () => void
      aiModelDownload: (
        id: string,
      ) => Promise<{ ok: boolean; error?: string; downloaded?: boolean; size?: string }>
      onAiModelProgress: (listener: (progress: AiModelProgress) => void) => () => void
      pathForFile: (file: File) => string
      onOpenPath: (listener: (path: string) => void) => () => void
      getAiSettings: () => Promise<unknown>
      kbEmbedMemory?: (texts: string[], kind: 'query' | 'doc') => Promise<number[][] | null>
      setAiSettings: (settings: unknown) => Promise<void>
      onAiSettingsChanged: (handler: () => void) => () => void
      openAiModelSettings: () => Promise<void>
      openSkillsSettings: () => Promise<void>
      openVideoModelSettings: () => Promise<void>
      skillsList: () => Promise<Array<{ name: string; description: string }>>
      skillText: (name: string) => Promise<string>
      gskStatus: () => Promise<{ loggedIn?: boolean } | null>
      getAiPanelPrefs: () => Promise<unknown>
      setAiPanelPrefs: (patch: Record<string, unknown>) => Promise<unknown>
      onAiPanelPrefsChanged: (handler: (prefs: unknown) => void) => () => void
      localImageRuntimeStatus: () => Promise<LocalImageRuntimeStatus>
      localImageModels: () => Promise<LocalImageModelState[]>
      localImageActiveConfig: () => Promise<{ modelId: string; autoStart: boolean }>
      localImageLanModels: () => Promise<LanImagePeer[]>
      onLocalImageLanChanged: (handler: (models: LanImagePeer[]) => void) => () => void
      localImageGenerate: (request: LocalImageGenerateRequest) => Promise<LocalImageGenerateResult>
      localImageTextDecoders: () => Promise<ImageTextDecoderState[]>
      localImageCancelGenerate: () => Promise<void>
      localVideoState: () => Promise<LocalVideoState>
      localVideoGenerate: (request: LocalVideoGenerateRequest) => Promise<LocalVideoGenerateResult>
      localVideoCancelGenerate: () => Promise<void>
      onLocalVideoProgress: (handler: (progress: LocalVideoJobProgress) => void) => () => void
      onLocalVideoChanged: (handler: () => void) => () => void
      onLocalImageChanged: (handler: () => void) => () => void
      apiImageModels: () => Promise<ApiImageModelOption[]>
      apiImageGenerate: (request: ApiImageGenerateRequest) => Promise<ApiImageGenerateResult>
      apiImageCancelGenerate: () => Promise<void>
      /** one recorded take through the configured speech engine */
      voiceTranscribe: (audio: unknown) => Promise<unknown>
      voiceStreamStart: (settings?: unknown) => Promise<unknown>
      voiceStreamPush: (
        sessionId: string,
        pcm: Float32Array,
        sampleRate: number,
      ) => Promise<unknown>
      voiceStreamStop: (sessionId: string) => Promise<unknown>
      voiceStreamCancel: (sessionId: string) => Promise<unknown>
      aiStream: (request: unknown) => Promise<void>
      aiStreamCancel: (requestId: string) => Promise<void>
      onAiStream: (listener: (chunk: unknown) => void) => () => void
    }
    /** chat history store registered by the shell */
    projectApi?: {
      resolveChat: (args: {
        filePath: string | null
        tempChatId?: string
      }) => Promise<{ projectId: string; chatId: string }>
      appendChat: (args: unknown) => Promise<void>
      loadChat: (args: { projectId: string; chatId: string; limit?: number }) => Promise<
        Array<{
          role: 'user' | 'assistant'
          text: string
          tools?: Array<{
            name: string
            summary: string
            isError?: boolean
            output?: string
          }>
        }>
      >
    }
  }
}

export {}
