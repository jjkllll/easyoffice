import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import { statfsSync } from 'node:fs'
import { probeMachine, type MachineProfile } from '../../../../../packages/local-models/src'
import {
  contextWindowFor,
  LLM_CATALOG,
  setLocalReadinessProbe,
  type DownloadSource,
} from '../../../../../packages/local-models/src'
import {
  clearActiveIf,
  installModel,
  installedModels,
  installedSizeGB,
  probeSources,
  removeModel,
  type DownloadProgressEvent,
} from './download'
import {
  localApiKey,
  resolveRuntime,
  openModelsFolder,
  runningInfo,
  runtimeLogTail,
  runtimeStatus,
  setRuntimeConfig,
  smokeChat,
  startRuntime,
  stopRuntime,
  readMeasured,
  recordMeasured,
  readActiveConfig,
  readActiveModel,
  runtimeExeName,
  setActiveModel,
  setAutoStart,
} from './runtime'
import { installRuntime, runtimeDownloadInfo, type RuntimeDownloadProgress } from './runtime-fetch'
import { syncLocalEndpoint } from './endpoint'
import { importGguf } from './import'

/**
 * Machine profile and weight downloads for the local-model pages. Probing is
 * best-effort: a blocked command or a missing driver yields "unknown", never an
 * error the UI has to handle. Downloads run one at a time (global queue).
 */

let cached: MachineProfile | null = null

/** At most one transfer; a second request is refused instead of queued silently. */
let active: { modelId: string; controller: AbortController } | null = null

function run(command: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 3000, windowsHide: true }, (error, stdout) => {
      if (error) {
        resolve({ ok: false, stdout: '' })
        return
      }
      resolve({ ok: true, stdout: String(stdout) })
    })
  })
}

function diskFreeGB(target: string): number | undefined {
  try {
    const stats = statfsSync(target)
    return (Number(stats.bavail) * Number(stats.bsize)) / 1024 ** 3
  } catch {
    return undefined
  }
}

/** The window to start one catalog model at, on this machine. */
async function fittedContext(modelId: string): Promise<number> {
  const spec = LLM_CATALOG.find((entry) => entry.id === modelId)
  if (!spec) return 16_384
  const machine = cached ?? (await probeThisMachine())
  return contextWindowFor(
    { contextTokens: spec.contextTokens, weightGB: spec.weightGB, paramsB: spec.paramsB },
    machine,
  )
}

export async function probeThisMachine(): Promise<MachineProfile> {
  const modelsDir = app.getPath('userData')
  const profile = await probeMachine({
    platform: process.platform,
    arch: process.arch,
    cpu: () => {
      const logical = availableParallelism()
      return Array.from({ length: logical }, () => ({
        model: cpus()[0]?.model ?? 'Unknown CPU',
        cores: logical,
      }))
    },
    totalMemoryGB: () => totalmem() / 1024 ** 3,
    run,
    diskFreeGB,
    modelsDir,
  })
  cached = profile
  return profile
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

/**
 * "Local is ready" = a model is installed and the runtime executable exists.
 * Registered once for the whole app so the settings handler can ask without
 * touching Electron or spawning anything.
 */
/**
 * Start the managed model on launch when the switch is on. Failures are logged
 * and swallowed: startup must never hang on a model that cannot load.
 */
async function autoStartLocalModel(): Promise<void> {
  const config = readActiveConfig()
  if (!config.autoStart || !config.modelId) return
  if (!installedModels().includes(config.modelId)) return
  if (resolveRuntime('') === 'missing') return
  try {
    const started = await startRuntime({
      modelId: config.modelId,
      // the window this machine can actually hold, not a hardcoded 16k
      context: await fittedContext(config.modelId),
      threads: 0,
      gpuLayers: 'auto',
    })
    syncLocalEndpoint({
      baseUrl: started.baseUrl,
      apiKey: started.apiKey,
      model: config.modelId,
      contextWindow: started.context,
    })
    broadcast('local-models:changed', { modelId: config.modelId, running: true })
  } catch (error) {
    console.warn(
      `[local-models] autostart failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function localModelReady(): boolean {
  const runtime = resolveRuntime('')
  if (runtime === 'missing') return false
  return installedModels().length > 0
}

export function registerLocalModelIpc(): void {
  setLocalReadinessProbe(localModelReady)
  // the app just became ready; a switch the user set last time is honored now
  void autoStartLocalModel()
  ipcMain.handle('local-models:machine', () => cached ?? probeThisMachine())
  ipcMain.handle('local-models:reprobe', () => {
    cached = null
    return probeThisMachine()
  })

  ipcMain.handle('local-models:installed', () =>
    installedModels().map((id) => {
      const spec = LLM_CATALOG.find((entry) => entry.id === id)
      return { id, label: spec?.label ?? id, sizeGB: installedSizeGB(id) }
    }),
  )

  ipcMain.handle('local-models:probe-sources', async (_event, modelId: unknown) => {
    const spec = LLM_CATALOG.find((entry) => entry.id === modelId) ?? LLM_CATALOG[0]
    return probeSources(spec)
  })

  ipcMain.handle(
    'local-models:download',
    async (_event, modelId: unknown, source: unknown, mirrorBase: unknown) => {
      const spec = LLM_CATALOG.find((entry) => entry.id === modelId)
      if (!spec) throw new Error('unknown model')
      if (active) throw new Error(`already downloading ${active.modelId}`)
      const controller = new AbortController()
      active = { modelId: spec.id, controller }
      const allowed: DownloadSource[] = ['auto', 'modelscope', 'huggingface', 'mirror']
      const picked = allowed.includes(source as DownloadSource)
        ? (source as DownloadSource)
        : 'auto'
      try {
        await installModel(spec, {
          source: picked,
          mirrorBase: typeof mirrorBase === 'string' ? mirrorBase : '',
          signal: controller.signal,
          onProgress: (event: DownloadProgressEvent) => {
            broadcast('local-models:progress', event)
          },
        })
        return { ok: true }
      } finally {
        active = null
      }
    },
  )

  ipcMain.handle('local-models:cancel-download', (_event, modelId: unknown) => {
    if (active && (typeof modelId !== 'string' || active.modelId === modelId)) {
      active.controller.abort()
    }
  })

  ipcMain.handle('local-models:remove', (_event, modelId: unknown) => {
    if (active && active.modelId === modelId) throw new Error('still downloading')
    removeModel(String(modelId))
    clearActiveIf(String(modelId))
  })

  /** Import .gguf files the user already has; the weights are not copied. */
  ipcMain.handle('local-models:import', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'GGUF',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'GGUF model', extensions: ['gguf'] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { imported: [], errors: [] }
    const imported: string[] = []
    const errors: Array<{ file: string; error: string }> = []
    for (const path of picked.filePaths) {
      try {
        const model = importGguf(path)
        imported.push(model.id)
      } catch (error) {
        errors.push({
          file: path,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return { imported, errors }
  })

  ipcMain.handle('local-models:active', () => readActiveModel())
  // read and write are separate channels: they used to share one, so every plain
  // read called setAutoStart(undefined === true) and erased what the user saved
  ipcMain.handle('local-models:auto-start', () => readActiveConfig().autoStart)
  ipcMain.handle('local-models:set-auto-start', (_event, enabled: unknown) =>
    setAutoStart(enabled === true),
  )
  ipcMain.handle('local-models:set-active', (_event, modelId: unknown) =>
    setActiveModel(typeof modelId === 'string' ? modelId : ''),
  )

  // ── runtime ────────────────────────────────────────────────────────
  ipcMain.handle('local-models:runtime-status', () => runtimeStatus())

  /** The window each catalog model will be started at on this machine. */
  ipcMain.handle('local-models:windows', async () => {
    const machine = cached ?? (await probeThisMachine())
    const out: Record<string, number> = {}
    for (const spec of LLM_CATALOG) {
      out[spec.id] = contextWindowFor(
        { contextTokens: spec.contextTokens, weightGB: spec.weightGB, paramsB: spec.paramsB },
        machine,
      )
    }
    return out
  })

  ipcMain.handle('local-models:runtime-config', (_event, input: unknown) => {
    const raw = (input ?? {}) as { execPath?: unknown; port?: unknown }
    setRuntimeConfig({
      ...(typeof raw.execPath === 'string' ? { execPath: raw.execPath } : {}),
      ...(typeof raw.port === 'number' ? { port: raw.port } : {}),
    })
    return runtimeStatus()
  })

  ipcMain.handle('local-models:runtime-start', async (_event, input: unknown) => {
    const raw = (input ?? {}) as {
      modelId?: unknown
      context?: unknown
      threads?: unknown
      gpuLayers?: unknown
    }
    const modelId = typeof raw.modelId === 'string' ? raw.modelId : ''
    if (!installedModels().includes(modelId) && !LLM_CATALOG.some((e) => e.id === modelId)) {
      throw new Error('unknown model')
    }
    const started = await startRuntime({
      modelId,
      context: typeof raw.context === 'number' ? raw.context : await fittedContext(modelId),
      threads: typeof raw.threads === 'number' ? raw.threads : 0,
      gpuLayers: typeof raw.gpuLayers === 'number' ? raw.gpuLayers : 'auto',
    })
    // a running model must also exist as an endpoint, or no picker can list it
    syncLocalEndpoint({
      baseUrl: started.baseUrl,
      apiKey: started.apiKey,
      model: modelId,
      contextWindow: started.context,
    })
    return started
  })

  ipcMain.handle('local-models:runtime-stop', () => {
    stopRuntime()
  })

  ipcMain.handle('local-models:runtime-log', () => runtimeLogTail())

  ipcMain.handle('local-models:runtime-info', () => runtimeDownloadInfo())

  /** Pick an existing llama-server: the escape hatch when a download is blocked. */
  ipcMain.handle('local-models:pick-runtime', async () => {
    const exe = runtimeExeName()
    const result = await dialog.showOpenDialog({
      title: 'llama-server',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'llama-server', extensions: ['exe'] }]
          : [{ name: 'llama-server', extensions: ['*'] }],
    })
    const picked = result.canceled ? '' : (result.filePaths[0] ?? '')
    if (!picked) return { ok: false, path: '' }
    setRuntimeConfig({ execPath: picked })
    return { ok: true, path: picked, expected: exe }
  })

  /** One-click runtime install: downloads, verifies and unpacks into user space. */
  ipcMain.handle('local-models:fetch-runtime', async () => {
    try {
      const exe = await installRuntime((progress: RuntimeDownloadProgress) => {
        broadcast('local-models:runtime-progress', progress)
      })
      return { ok: true, path: exe }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      broadcast('local-models:runtime-progress', {
        phase: 'error',
        received: 0,
        total: 0,
        error: message,
      })
      return { ok: false, error: message }
    }
  })
  ipcMain.handle('local-models:measured', () => readMeasured())

  /** What the settings page needs to write the endpoint declaration. */
  ipcMain.handle('local-models:endpoint', () => {
    const info = runningInfo()
    return {
      baseUrl: info?.baseUrl ?? `http://127.0.0.1:18321/v1`,
      apiKey: localApiKey(),
      model: info?.modelId ?? '',
      running: info !== null,
    }
  })
  ipcMain.handle('local-models:open-models', () => openModelsFolder())

  /**
   * Three-stage test: runtime present → server answers → a real chat round trip.
   * Each stage reports separately so the UI can name what failed.
   */
  ipcMain.handle('local-models:test', async (_event, input: unknown) => {
    const raw = (input ?? {}) as { modelId?: unknown; context?: unknown }
    const modelId = typeof raw.modelId === 'string' ? raw.modelId : ''
    const stages: Array<{ stage: 'runtime' | 'connect' | 'chat'; ok: boolean; detail: string }> = []
    const status = await runtimeStatus()
    if (status.source === 'missing') {
      return {
        ok: false,
        stages: [{ stage: 'runtime', ok: false, detail: 'no llama.cpp runtime found' }],
      }
    }
    stages.push({
      stage: 'runtime',
      ok: true,
      detail: `${status.source}: ${status.version ?? 'version unknown'}`,
    })

    let info = runningInfo()
    const started = info === null
    if (!info) {
      try {
        await startRuntime({
          modelId,
          context: typeof raw.context === 'number' ? raw.context : await fittedContext(modelId),
          threads: 0,
          gpuLayers: 'auto',
        })
        info = runningInfo()
      } catch (error) {
        stages.push({
          stage: 'connect',
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        })
        return { ok: false, stages }
      }
    }
    stages.push({
      stage: 'connect',
      ok: info !== null,
      detail: info ? `listening on ${info.baseUrl}` : 'not listening',
    })

    if (info) {
      const smoke = await smokeChat()
      stages.push({ stage: 'chat', ok: smoke.ok, detail: smoke.detail })
      // a real measurement replaces the estimate in the recommendation
      if (smoke.ok && smoke.tokPerSec !== undefined) recordMeasured(modelId, smoke.tokPerSec)
    }
    if (started) stopRuntime()
    return { ok: stages.every((stage) => stage.ok), stages }
  })
}
