import type { MachineProfile, SourceProbe } from '../../../../../packages/local-models/src'

/** Structural bridge to the shell main process (`window.localModels`). */
export interface LocalModelsApi {
  machine(): Promise<MachineProfile>
  reprobe(): Promise<MachineProfile>
  installed(): Promise<Array<{ id: string; label: string; sizeGB: number }>>
  probeSources(modelId?: string): Promise<SourceProbe>
  download(modelId: string, source?: string, mirrorBase?: string): Promise<{ ok: boolean }>
  cancelDownload(modelId?: string): Promise<void>
  remove(modelId: string): Promise<void>
  measured(): Promise<Record<string, number>>
  importModels(): Promise<{
    imported: string[]
    errors: Array<{ file: string; error: string }>
  }>
  active(): Promise<string>
  setActive(modelId: string): Promise<string>
  onProgress(handler: (event: DownloadProgressEvent) => void): () => void
  runtimeStatus(): Promise<RuntimeStatus>
  /** the context window each catalog model will start at on this machine */
  windows(): Promise<Record<string, number>>
  setRuntimeConfig(input: { execPath?: string; port?: number }): Promise<RuntimeStatus>
  startRuntime(input: {
    modelId: string
    context?: number
    threads?: number
    gpuLayers?: number
  }): Promise<{ baseUrl: string; apiKey: string; alias: string; context: number }>
  stopRuntime(): Promise<void>
  runtimeLog(): Promise<string[]>
  endpoint(): Promise<{
    baseUrl: string
    apiKey: string
    model: string
    running: boolean
    context?: number | null
  }>
  test(input: { modelId: string; context?: number }): Promise<{
    ok: boolean
    stages: Array<{ stage: 'runtime' | 'connect' | 'chat'; ok: boolean; detail: string }>
  }>
  openModels(): Promise<void>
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
  logTail: string[]
}

export interface DownloadProgressEvent {
  modelId: string
  phase: 'resolving' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error'
  received: number
  total: number
  error?: string
}

export function localModelsApi(): LocalModelsApi | undefined {
  return (globalThis as { localModels?: LocalModelsApi }).localModels
}
