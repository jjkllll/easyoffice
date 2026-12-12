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
      /** AI background-removal weights (downloaded on demand, one file per model) */
      aiModelStatus: (id?: string) => Promise<AiModelStatus[]>
      aiModelDelete: (id: string) => Promise<AiModelStatus>
      aiModelBytes: (id: string) => Promise<Uint8Array | null>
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
      aiStream: (request: unknown) => Promise<void>
      aiStreamCancel: (requestId: string) => Promise<void>
      onAiStream: (listener: (chunk: unknown) => void) => () => void
    }
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
