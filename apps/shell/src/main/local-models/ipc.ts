import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { availableParallelism, cpus, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import { rmSync, statfsSync, statSync } from 'node:fs'
import {
  probeMachine,
  type MachineProfile,
  type ModelSpec,
} from '@easyoffice/local-models'
import {
  buildPromptPlanQuestions,
  CONTEXT_STEPS,
  budgetFor,
  contextWindowFor,
  estimateKvGB,
  setLocalReadinessProbe,
  type DownloadSource,
} from '@easyoffice/local-models'
import {
  clearActiveIf,
  installModel,
  installedModels,
  installedSizeGB,
  llmModelsRoot,
  readModelManifest,
  probeSources,
  setModelsRoot,
  removeModel,
  type DownloadProgressEvent,
} from './download'
import {
  chatServiceInfo,
  localApiKey,
  openModelsFolder,
  runningInfo,
  runningSlots,
  runtimeAvailable,
  runtimeLogTail,
  runtimeStatus,
  setAutoGpuLayers,
  setRuntimeConfig,
  setStartMemoryGuard,
  probeSystemOne,
  smokeChat,
  testChat,
  sendSystemOne,
  startRuntime,
  stopRole,
  readMeasured,
  recordMeasured,
  concurrencySlots,
  readActiveConfig,
  readActiveModel,
  restartChatRuntime,
  setParallelSlots,
  setDecisionAutoStart,
  runtimeExeName,
  setActiveModel,
  setAutoStart,
} from './runtime'
import { installRuntime, runtimeDownloadInfo, type RuntimeDownloadProgress } from './runtime-fetch'
import { runMattingCpu, stopMattingCpu } from './cutout-cpu'
import { activeMattingModel, userMattingModelPath } from './matting-model'
import { broadcastAiModelChanged } from '../../../../image/src/main/image-main'
import { readSettings } from './endpoint'
import {
  purgeDecisionFromChatEndpoint,
  removeLocalRoleEndpoint,
  syncLocalRoleEndpoint,
} from './endpoint'
import { importGguf, isDecisionCapableModel } from './import'
import { decisionReady, recentRoutes, routeSkill } from './router'
import { agentModelCatalog } from './agent-catalog'
import {
  activeDecisionCatalog,
  activeLlmCatalog,
  cachedCloudLocalCatalog,
  fetchCloudLocalCatalog,
} from './cloud-catalog'

/**
 * Machine profile and weight downloads for the local-model pages. Probing is
 * best-effort: a blocked command or a missing driver yields "unknown", never an
 * error the UI has to handle. Downloads run one at a time (global queue).
 */

let cached: MachineProfile | null = null

/** At most one transfer; a second request is refused instead of queued silently. */

/** The matting specs the CPU path needs (normalization and output kind). */
const MATTING_SPECS: Record<
  string,
  {
    mean: readonly [number, number, number]
    std: readonly [number, number, number]
    probability: boolean
  }
> = {
  u2netp: {
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    probability: true,
  },
}

let active: { modelId: string; controller: AbortController } | null = null
/** Last progress of that transfer: a page opened mid-download shows 下载中. */
let activeProgress: {
  modelId: string
  phase: string
  received: number
  total: number
} | null = null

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

/** A dedicated/usable GPU gets full offload; otherwise run on CPU instead of risking Vulkan OOM. */
function gpuLayersForSpec(spec: { weightGB: number } | undefined, machine: MachineProfile): number {
  if (!spec) return 0
  const gpus = machine.gpus.filter((gpu) => gpu.memoryGB > 0)
  const unified = gpus.find((gpu) => gpu.unified)
  if (unified) return spec.weightGB <= unified.memoryGB * 0.55 ? 99 : 0
  const best = gpus.filter((gpu) => !gpu.unified).sort((a, b) => b.memoryGB - a.memoryGB)[0]
  if (!best) return 0
  return spec.weightGB <= best.memoryGB * 0.7 ? 99 : 0
}

/** Catalog metadata, or the manifest metadata of an imported GGUF. */
function modelSpecFor(modelId: string): ModelSpec | null {
  const known = [...activeLlmCatalog(), ...activeDecisionCatalog()].find(
    (entry) => entry.id === modelId,
  )
  if (known) return known
  const manifest = readModelManifest(modelId)
  if (!manifest || manifest.imported !== true) return null
  const role: 'chat' | 'decision' = manifest.role === 'decision' ? 'decision' : 'chat'
  return {
    id: modelId,
    kind: 'llm',
    label: typeof manifest.label === 'string' && manifest.label ? manifest.label : modelId,
    paramsB: typeof manifest.paramsB === 'number' ? manifest.paramsB : 0,
    quantization: typeof manifest.quantization === 'string' ? manifest.quantization : 'GGUF',
    weightGB: installedSizeGB(modelId),
    contextTokens: typeof manifest.contextTokens === 'number' ? manifest.contextTokens : 4_096,
    toolCalling: manifest.toolCalling === true,
    license: null,
    role,
    ...(manifest.api === 'systemone'
      ? { api: 'systemone' as const, structuredOutput: true }
      : { api: 'chat' as const }),
    sources: {},
  }
}

/** The window to start one catalog or imported model at, on this machine. */
async function fittedContext(modelId: string, parallel = concurrencySlots()): Promise<number> {
  const spec = modelSpecFor(modelId)
  if (!spec) return 16_384
  const machine = cached ?? (await probeThisMachine())
  const budget = budgetFor(machine)
  const ceiling = Math.min(spec.contextTokens, CONTEXT_STEPS[CONTEXT_STEPS.length - 1] ?? 32_768)
  let chosen = CONTEXT_STEPS[0] ?? 8_192
  for (const step of CONTEXT_STEPS) {
    if (step > ceiling) break
    // every parallel slot needs its own KV cache; keep the total inside the budget
    const needs = spec.weightGB + estimateKvGB(spec.paramsB, step) * parallel + 0.8
    if (needs <= budget.availableGB) chosen = step
  }
  const fitted = Math.min(chosen, ceiling)
  // CPU inference needs more RAM headroom than the recommendation budget assumes.
  return gpuLayersForSpec(spec, machine) === 0 ? Math.min(fitted, 8_192) : fitted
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
  const decision = readSettings().localLlm?.decision
  // the decision slot has its own switch; it only runs when one is configured
  if (config.decisionAutoStart && decision?.enabled === true && decision.modelId) {
    if (
      isDecisionCapableModel(decision.modelId) &&
      installedModels().includes(decision.modelId) &&
      runtimeAvailable() &&
      !runningInfo('decision')
    ) {
      try {
        const started = await startRuntime({
          modelId: decision.modelId,
          role: 'decision',
          context: decision.context,
          threads: 0,
          gpuLayers: 'auto',
          autoStarted: true,
        })
        syncLocalRoleEndpoint(
          {
            baseUrl: started.baseUrl,
            apiKey: started.apiKey,
            model: decision.modelId,
            contextWindow: started.context,
          },
          'decision',
        )
      } catch (error) {
        console.warn(
          `[local-models] decision autostart failed: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  if (!config.autoStart || !config.modelId) return
  if (!installedModels().includes(config.modelId)) return
  if (!runtimeAvailable()) return
  try {
    const started = await startRuntime({
      modelId: config.modelId,
      // the window this machine can actually hold, not a hardcoded 16k
      context: await fittedContext(config.modelId),
      threads: 0,
      gpuLayers: 'auto',
      autoStarted: true,
    })
    syncLocalRoleEndpoint(
      {
        baseUrl: started.baseUrl,
        apiKey: started.apiKey,
        model: config.modelId,
        contextWindow: started.context,
      },
      'chat',
    )
    broadcast('local-models:changed', { modelId: config.modelId, running: true })
  } catch (error) {
    console.warn(
      `[local-models] autostart failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function localModelReady(): boolean {
  if (!runtimeAvailable()) return false
  // a decision-only install cannot serve chat turns
  return installedModels().some((id) => !isDecisionCapableModel(id))
}

/** Rebind the running chat runtime after the LAN-share switch changes. */
export async function restartChatForRuntimeSettings(): Promise<void> {
  try {
    const current = chatServiceInfo()
    if (!current) return
    // recompute the per-slot context for the current concurrency/memory budget
    const started = await restartChatRuntime({ context: await fittedContext(current.modelId) })
    if (!started) return
    syncLocalRoleEndpoint(
      {
        baseUrl: started.baseUrl,
        apiKey: started.apiKey,
        model: started.alias,
        contextWindow: started.context,
      },
      'chat',
    )
  } catch (error) {
    removeLocalRoleEndpoint('chat')
    throw error
  }
}

export function registerLocalModelIpc(): void {
  setLocalReadinessProbe(localModelReady)
  ipcMain.handle('local-models:catalog', () => ({
    updatedAt: cachedCloudLocalCatalog()?.updatedAt ?? '',
    llm: activeLlmCatalog(),
    decision: activeDecisionCatalog(),
  }))
  ipcMain.handle('local-models:model-catalog', () => agentModelCatalog())
  ipcMain.handle('local-models:catalog-refresh', async () => {
    const info = await fetchCloudLocalCatalog()
    return {
      updatedAt: info.updatedAt,
      counts: info.counts,
      llm: activeLlmCatalog(),
      decision: activeDecisionCatalog(),
    }
  })
  // a build before this one wrote the decision model into the chat picker; drop
  // that entry once so it disappears from every model list without a manual fix
  removeLocalRoleEndpoint('decision')
  // and a chat endpoint left pointing at a decision model is repaired as well
  purgeDecisionFromChatEndpoint((id) => isDecisionCapableModel(id))
  setStartMemoryGuard(async (modelId, context) => {
    const spec = modelSpecFor(modelId)
    if (!spec) return null
    const machine = cached ?? (await probeThisMachine())
    const budget = budgetFor(machine)
    // The recommendation's 0.8 GB overhead is deliberately conservative; the
    // actual runtime has already been observed to fit at the budget line, so the
    // start guard compares weights + KV only and leaves headroom to the runtime.
    const need = (model: ModelSpec, ctx: number): number =>
      model.weightGB + estimateKvGB(model.paramsB, ctx)
    const used = runningSlots().reduce((sum, slot) => {
      const running = modelSpecFor(slot.modelId)
      return sum + (running ? need(running, slot.context) : 0)
    }, 0)
    const total = used + need(spec, context)
    if (total > budget.availableGB + 0.05) {
      return `not enough memory for ${spec.label} at ${Math.round(context / 1024)}k: needs ~${total.toFixed(1)} GB, budget ${budget.availableGB.toFixed(1)} GB${used > 0 ? ` (running ~${used.toFixed(1)} GB)` : ''}. Lower the context or stop the other model.`
    }
    return null
  })
  setAutoGpuLayers(async (modelId) => {
    const spec = modelSpecFor(modelId) ?? undefined
    const machine = cached ?? (await probeThisMachine())
    return gpuLayersForSpec(spec, machine)
  })
  // The switch the user set last time is honored once Electron is ready:
  // spawning a runtime before app ready can fail on some hosts.
  void app.whenReady().then(() => autoStartLocalModel())
  ipcMain.handle('local-models:machine', () => cached ?? probeThisMachine())
  ipcMain.handle('local-models:reprobe', () => {
    cached = null
    return probeThisMachine()
  })

  ipcMain.handle('local-models:installed', () =>
    installedModels().map((id) => {
      const spec = modelSpecFor(id)
      const manifest = readModelManifest(id)
      return {
        id,
        label: spec?.label ?? id,
        sizeGB: installedSizeGB(id),
        decisionCapable: spec?.api === 'systemone' && spec?.role === 'decision',
        imported: manifest?.imported === true,
        paramsB: spec?.paramsB ?? 0,
        quantization: spec?.quantization ?? 'GGUF',
        contextTokens: spec?.contextTokens ?? 0,
        toolCalling: spec?.toolCalling === true,
      }
    }),
  )

  ipcMain.handle('local-models:probe-sources', async (_event, modelId: unknown) => {
    const spec =
      [...activeLlmCatalog(), ...activeDecisionCatalog()].find((entry) => entry.id === modelId) ??
      activeLlmCatalog()[0]
    return probeSources(spec)
  })

  ipcMain.handle(
    'local-models:download',
    async (_event, modelId: unknown, source: unknown, mirrorBase: unknown) => {
      const spec = [...activeLlmCatalog(), ...activeDecisionCatalog()].find(
        (entry) => entry.id === modelId,
      )
      if (!spec) throw new Error(`unknown model: ${modelId}`)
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
            activeProgress = ['done', 'error', 'cancelled'].includes(event.phase)
              ? null
              : {
                  modelId: event.modelId,
                  phase: event.phase,
                  received: event.received,
                  total: event.total,
                }
            broadcast('local-models:progress', event)
          },
        })
        return { ok: true }
      } finally {
        active = null
        activeProgress = null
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
  ipcMain.handle('local-models:import', async (_event, role: unknown) => {
    const target: 'chat' | 'decision' = role === 'decision' ? 'decision' : 'chat'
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
        const model = importGguf(path, target)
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
  ipcMain.handle('local-models:decision-auto-start', (_event, enabled: unknown) =>
    setDecisionAutoStart(enabled === true),
  )
  ipcMain.handle(
    'local-models:decision-auto-start-on',
    () => readActiveConfig().decisionAutoStart === true,
  )
  // read and write are separate channels: they used to share one, so every plain
  // read called setAutoStart(undefined === true) and erased what the user saved
  ipcMain.handle('local-models:auto-start', () => readActiveConfig().autoStart)
  ipcMain.handle('local-models:set-auto-start', (_event, enabled: unknown) =>
    setAutoStart(enabled === true),
  )
  ipcMain.handle('local-models:set-active', (_event, modelId: unknown) =>
    setActiveModel(typeof modelId === 'string' ? modelId : ''),
  )
  ipcMain.handle('local-models:parallel', () => concurrencySlots())
  ipcMain.handle('local-models:set-parallel', async (_event, slots: unknown) => {
    const saved = setParallelSlots(Number(slots))
    await restartChatForRuntimeSettings()
    return saved
  })

  // ── runtime ────────────────────────────────────────────────────────
  ipcMain.handle('local-models:runtime-status', async () => {
    const status = await runtimeStatus()
    return { ...status, role: runningInfo()?.role ?? null }
  })

  /** The window each catalog model will be started at on this machine. */
  ipcMain.handle('local-models:windows', async () => {
    const machine = cached ?? (await probeThisMachine())
    const out: Record<string, number> = {}
    for (const spec of activeLlmCatalog()) {
      out[spec.id] = contextWindowFor(
        { contextTokens: spec.contextTokens, weightGB: spec.weightGB, paramsB: spec.paramsB },
        machine,
      )
    }
    for (const id of installedModels()) {
      if (out[id] !== undefined) continue
      const spec = modelSpecFor(id)
      if (!spec) continue
      out[id] = contextWindowFor(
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
      role?: unknown
      context?: unknown
      threads?: unknown
      gpuLayers?: unknown
    }
    const role: 'chat' | 'decision' = raw.role === 'decision' ? 'decision' : 'chat'
    const modelId = typeof raw.modelId === 'string' ? raw.modelId : ''
    // a decision model only works through /v1/systemone; starting it as chat
    // would register a chat endpoint that cannot answer a chat request
    if (role === 'chat' && isDecisionCapableModel(modelId)) {
      throw new Error(
        `${modelId} is a decision model: enable and start it under 大语言模型 › 本地决策模型`,
      )
    }
    if (role === 'decision' && !isDecisionCapableModel(modelId)) {
      throw new Error(
        `${modelId || '(empty)'} is not a System One decision model; choose a decision-capable model`,
      )
    }
    if (
      !installedModels().includes(modelId) &&
      ![...activeLlmCatalog(), ...activeDecisionCatalog()].some((e) => e.id === modelId)
    ) {
      throw new Error('unknown model')
    }
    const started = await startRuntime({
      modelId,
      role,
      context:
        typeof raw.context === 'number'
          ? raw.context
          : await fittedContext(modelId, role === 'chat' ? concurrencySlots() : 1),
      threads: typeof raw.threads === 'number' ? raw.threads : 0,
      gpuLayers: typeof raw.gpuLayers === 'number' ? raw.gpuLayers : 'auto',
    })
    // a running model must also exist as an endpoint, or no picker can list it
    syncLocalRoleEndpoint(
      {
        baseUrl: started.baseUrl,
        apiKey: started.apiKey,
        model: modelId,
        contextWindow: started.context,
      },
      role,
    )
    return started
  })

  ipcMain.handle('local-models:runtime-stop', (_event, role: unknown) => {
    const which: 'chat' | 'decision' = role === 'decision' ? 'decision' : 'chat'
    stopRole(which)
    removeLocalRoleEndpoint(which)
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
    // only fill the field; the page's Save button commits the path
    return { ok: true, path: picked, expected: exe }
  })

  /** One-click runtime install: downloads, verifies and unpacks into user space. */
  ipcMain.handle('local-models:fetch-runtime', async (_event, variantRaw: unknown) => {
    const variant = variantRaw === 'cuda' ? 'cuda' : 'vulkan'
    try {
      const exe = await installRuntime((progress: RuntimeDownloadProgress) => {
        broadcast('local-models:runtime-progress', progress)
      }, variant)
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

  /** A download in flight, so a reopened page does not offer "下载" again. */
  ipcMain.handle('local-models:download-state', () => activeProgress)

  /**
   * Cutout (matting) weights are plain `.onnx` files the image app drops into
   * `models/`. Listing them here gives the same management row as every other
   * kind instead of a "coming soon" placeholder.
   */
  ipcMain.handle('local-models:matting-list', () => {
    const known = [{ id: 'u2netp', label: '通用抠图 U2Net 便携版', minBytes: 3 * 1024 * 1024 }]
    const out: Array<{
      id: string
      label: string
      bytes: number
      ready: boolean
      partialBytes: number
      bundled?: boolean
    }> = []
    const sizeOf = (path: string): number => {
      try {
        return statSync(path).size
      } catch {
        return 0
      }
    }
    for (const spec of known) {
      const chosen = activeMattingModel(spec.id, spec.minBytes)
      const part = userMattingModelPath(spec.id) + '.part'
      const partialBytes = sizeOf(part)
      out.push({
        id: spec.id,
        label: spec.label,
        bytes: chosen.bytes,
        ready: chosen.bytes >= spec.minBytes,
        partialBytes,
        bundled: chosen.bundled,
      })
    }
    return out
  })

  /**
   * CPU matting for the image editor: the renderer sends the already-resized
   * RGBA square and gets the alpha mask back. Used when no GPU backend exists
   * (a 1024-input model cannot run in the renderer's wasm heap).
   */
  ipcMain.handle('local-models:matting-infer', async (_event, payload: unknown) => {
    const request = (payload ?? {}) as Record<string, unknown>
    const id = typeof request.modelId === 'string' ? request.modelId : ''
    const side = typeof request.side === 'number' ? Math.round(request.side) : 0
    const rgba = request.rgba instanceof Uint8Array ? request.rgba : null
    if (!id || side < 64 || side > 2048 || !rgba) throw new Error('invalid matting request')
    const spec = MATTING_SPECS[id]
    if (!spec) throw new Error(`unknown matting model: ${id}`)
    const mask = await runMattingCpu({
      modelPath: activeMattingModel(id).path,
      side,
      rgba,
      mean: spec.mean,
      std: spec.std,
      probability: spec.probability,
    })
    return { mask, side }
  })

  ipcMain.handle('local-models:matting-cancel', () => {
    stopMattingCpu()
    return { ok: true }
  })

  ipcMain.handle('local-models:matting-remove', (_event, modelId: unknown) => {
    const id = typeof modelId === 'string' ? modelId : ''
    if (!['u2netp'].includes(id)) throw new Error('unknown model')
    const file = userMattingModelPath(id)
    rmSync(file, { force: true })
    rmSync(file + '.part', { force: true })
    // invalidate both caches: the renderer's ONNX session and the main-process
    // CPU session both point at bytes that are gone
    // the worker holds the graph: recycle it so a replaced file cannot be reused
    stopMattingCpu()
    broadcastAiModelChanged(id)
    return { ok: true }
  })

  // ── decision router (path A: no LLM involved) ──────────────────────
  const inflightRoutes = new Map<string, AbortController>()
  ipcMain.handle('local-models:decision-ready', () => decisionReady())
  ipcMain.handle('local-models:route', async (_event, raw: unknown) => {
    const input = (raw ?? {}) as {
      app?: unknown
      intent?: unknown
      context?: unknown
      requestId?: unknown
    }
    const app = typeof input.app === 'string' ? input.app : 'docs'
    const intent = typeof input.intent === 'string' ? input.intent.slice(0, 2_000) : ''
    if (!intent)
      return {
        outcome: 'fallback',
        reason: 'none',
        skill: null,
        confidence: 0,
        alternatives: [],
        latencyMs: 0,
      }
    const requestId = typeof input.requestId === 'string' ? input.requestId : undefined
    const controller = requestId ? new AbortController() : undefined
    if (requestId && controller) inflightRoutes.set(requestId, controller)
    try {
      return await routeSkill({
        app: app as never,
        intent,
        context: (input.context ?? {}) as never,
        shadow: (input as { shadow?: unknown }).shadow === true,
        plan: (input as { plan?: unknown }).plan === true,
        ...(controller ? { signal: controller.signal } : {}),
      })
    } finally {
      if (requestId) inflightRoutes.delete(requestId)
    }
  })
  ipcMain.handle('local-models:route-cancel', (_event, raw: unknown) => {
    const requestId =
      typeof raw === 'string'
        ? raw
        : raw &&
            typeof raw === 'object' &&
            typeof (raw as { requestId?: unknown }).requestId === 'string'
          ? String((raw as { requestId: string }).requestId)
          : null
    if (!requestId) return false
    const controller = inflightRoutes.get(requestId)
    if (!controller) return false
    controller.abort()
    return true
  })
  ipcMain.handle('local-models:route-log', () => recentRoutes())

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

  ipcMain.handle('local-models:models-dir', () => llmModelsRoot())

  /** Move the model folder (a system drive with 2 GB free cannot hold a 3 GB model). */
  ipcMain.handle('local-models:pick-models-dir', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'models',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false }
    const oldRoot = llmModelsRoot()
    const oldModels = installedModels().length
    const dir = setModelsRoot(picked.filePaths[0])
    return { ok: true, dir, oldModels: dir === oldRoot ? 0 : oldModels, oldRoot }
  })

  /**
   * Three-stage test: runtime present → server answers → a real chat round trip.
   * Each stage reports separately so the UI can name what failed.
   */
  ipcMain.handle('local-models:test', async (_event, input: unknown) => {
    const raw = (input ?? {}) as {
      modelId?: unknown
      context?: unknown
      role?: unknown
      message?: unknown
    }
    const modelId = typeof raw.modelId === 'string' ? raw.modelId : ''
    const message = typeof raw.message === 'string' ? raw.message.trim() : ''
    const role: 'chat' | 'decision' =
      raw.role === 'decision' || (raw.role !== 'chat' && isDecisionCapableModel(modelId))
        ? 'decision'
        : 'chat'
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
    if (role === 'decision' && !isDecisionCapableModel(modelId)) {
      stages.push({
        stage: 'connect',
        ok: false,
        detail: `${modelId || '(empty)'} is not a System One decision model`,
      })
      return { ok: false, stages }
    }

    let info = runningInfo(role)
    const started = info === null
    if (!info) {
      try {
        await startRuntime({
          modelId,
          role,
          context: typeof raw.context === 'number' ? raw.context : await fittedContext(modelId),
          threads: 0,
          gpuLayers: 'auto',
        })
        info = runningInfo(role)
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
      const spec = modelSpecFor(info.modelId)
      let reply = ''
      let decision: Awaited<ReturnType<typeof sendSystemOne>> | undefined
      if (role === 'decision' || spec?.api === 'systemone') {
        // decision models answer typed questions, not chat: prove that instead
        if (message) {
          const probe = await sendSystemOne(message, buildPromptPlanQuestions())
          decision = probe
          stages.push({ stage: 'chat', ok: probe.ok, detail: probe.detail })
        } else {
          const probe = await probeSystemOne()
          stages.push({ stage: 'chat', ok: probe.ok, detail: probe.detail })
        }
      } else {
        const smoke = message ? await testChat(message) : { ...(await smokeChat()), reply: '' }
        stages.push({ stage: 'chat', ok: smoke.ok, detail: smoke.detail })
        reply = smoke.reply
        // a real measurement replaces the estimate in the recommendation
        if (smoke.ok && smoke.tokPerSec !== undefined) recordMeasured(modelId, smoke.tokPerSec)
      }
      if (started) stopRole(role)
      return {
        ok: stages.every((stage) => stage.ok),
        stages,
        ...(reply ? { reply } : {}),
        ...(decision ? { decision } : {}),
      }
    }
    if (started) stopRole(role)
    return { ok: stages.every((stage) => stage.ok), stages }
  })
}
