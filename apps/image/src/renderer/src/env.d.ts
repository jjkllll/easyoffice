import type { AiModelProgress, AiModelStatus, OpenedImage } from '../../preload'
import type { MacroBridge } from '../../../../../packages/macros/src'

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
      onAiSettingsChanged: (handler: () => void) => () => void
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
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
