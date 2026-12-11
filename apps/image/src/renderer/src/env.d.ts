import type { OpenedImage } from '../../preload'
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
      /** AI background-removal model (downloaded on demand) */
      aiModelStatus: () => Promise<{ downloaded: boolean; bytes: number; size: string; path: string }>
      aiModelDelete: () => Promise<{ downloaded: boolean; bytes: number; size: string; path: string }>
      aiModelBytes: () => Promise<Uint8Array | null>
      aiModelDownload: () => Promise<{ ok: boolean; error?: string; downloaded?: boolean; size?: string }>
      onAiModelProgress: (
        listener: (progress: { received: number; total: number; host?: string; done?: boolean }) => void,
      ) => () => void
      pathForFile: (file: File) => string
      onOpenPath: (listener: (path: string) => void) => () => void
      getAiSettings: () => Promise<unknown>
      aiStream: (request: unknown) => Promise<void>
      aiStreamCancel: (requestId: string) => Promise<void>
      onAiStream: (listener: (chunk: unknown) => void) => () => void
    }
    /** absent outside the desktop shell */
    macroApi?: MacroBridge
  }
}

export {}
