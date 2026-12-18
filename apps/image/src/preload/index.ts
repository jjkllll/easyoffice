import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createMacroBridge } from '../../../../packages/macros/src/preload'

export interface AiModelStatus {
  id: string
  downloaded: boolean
  bytes: number
  size: string
  path: string
}

export interface AiModelProgress {
  id?: string
  received: number
  total: number
  host?: string
  done?: boolean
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
  onAiSettingsChanged: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('ai:settings-changed', listener)
    return () => ipcRenderer.removeListener('ai:settings-changed', listener)
  },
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

contextBridge.exposeInMainWorld('macroApi', createMacroBridge(ipcRenderer))
contextBridge.exposeInMainWorld('localModels', {
  decisionReady: () => ipcRenderer.invoke('local-models:decision-ready'),
  route: (input: unknown) => ipcRenderer.invoke('local-models:route', input),
  cancelRoute: (requestId: string) => ipcRenderer.invoke('local-models:route-cancel', requestId),
  routeLog: () => ipcRenderer.invoke('local-models:route-log'),
})
