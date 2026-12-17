import type { MachineProfile, SourceProbe } from '../../../../../packages/local-models/src'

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
  test(input: { modelId: string; context?: number; role?: 'chat' | 'decision' }): Promise<{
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
