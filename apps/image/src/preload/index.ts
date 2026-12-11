import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createMacroBridge } from '../../../../packages/macros/src/preload'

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
