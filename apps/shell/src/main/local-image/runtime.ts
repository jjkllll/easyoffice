/**
 * Local image-generation runtime: stable-diffusion.cpp's sd-server.
 *
 * The binary is bundled with the app (resources/sd/<platform>/). The Vulkan
 * package includes the CPU backend too, so one build covers both: with a Vulkan
 * device the server picks it, and on a CPU-only machine we pass --backend cpu.
 * Models are not managed here yet — the runtime alone is what this page shows.
 */
import { app, BrowserWindow } from 'electron'
import runtimeManifest from '../../../../../tools/sd-runtime.json'
import { imageModelArgs, imageModelInstalled, listImageModels } from './models'
import { imageTextDecoderFile, imageTextDecoderInstalled } from './text-decoders'
import { readLanConfig, type LanImageService } from '../local-models/lan-config'
import { findLanImageModel, lanImageModels } from '../local-models/lan-share'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { imageModelsRoot } from '../local-models/download'
import { nativeRuntimeEnv } from '../native-env'
import { isImageComputeFailure } from './compute-failure'
import { cudaSupport, cudaVersionAtLeast, pickCudaGpuVariant } from '../cuda-support'
import { cudaRuntimeEntry, cudaRuntimeInstalled } from '../cuda-runtime'
import { cachedRuntimePackages } from '../local-models/cloud-catalog'

const run = promisify(execFile)

export type ImageBackend = 'cuda' | 'vulkan' | 'cpu'

export interface ImageDevice {
  kind: string
  description: string
}

export interface ImageRuntimeStatus {
  available: boolean
  path: string
  source: 'bundled' | 'user' | 'missing'
  version: string
  /** backend that will be used when starting (or is running) */
  backend: ImageBackend
  devices: ImageDevice[]
  /** the GPU device's description, null on a CPU-only machine */
  gpuDevice: string | null
  running: boolean
  port: number
  logTail: string[]
  modelsDir: string
  /** the model loaded into the running server, null when started bare */
  modelId: string | null
  /** whether a pinned runtime archive exists for this platform */
  canDownload: boolean
  /** whether the optional CUDA package matches this machine's GPU and driver */
  canDownloadCuda: boolean
  /** CUDA sd-server already unpacked into user space */
  cudaInstalled: boolean
  /** remaining CUDA download size: package plus shared libs when missing */
  cudaSizeBytes: number
}

const DEFAULT_PORT = 18324
const LOG_LIMIT = 60

export function imageRuntimeKey(): string {
  return `${process.platform}-${process.arch}`
}

export function imageRuntimeExeName(): string {
  return process.platform === 'win32' ? 'sd-server.exe' : 'sd-server'
}

export function imageModelsDir(): string {
  return imageModelsRoot()
}

export function userImageRuntimeDir(variant: 'vulkan' | 'cuda' = 'vulkan'): string {
  const key = variant === 'cuda' ? `${imageRuntimeKey()}-cuda` : imageRuntimeKey()
  return join(app.getPath('userData'), 'sd', key)
}

export function imageRuntimeCandidates(): Array<{
  path: string
  source: 'user' | 'bundled'
  variant: 'cuda' | 'vulkan'
}> {
  const key = imageRuntimeKey()
  const exe = imageRuntimeExeName()
  const candidates: Array<{
    path: string
    source: 'user' | 'bundled'
    variant: 'cuda' | 'vulkan'
  }> = [
    { path: join(userImageRuntimeDir('cuda'), exe), source: 'user', variant: 'cuda' },
    { path: join(userImageRuntimeDir('vulkan'), exe), source: 'user', variant: 'vulkan' },
  ]
  if (process.resourcesPath) {
    candidates.push({
      path: join(process.resourcesPath, 'sd', key, exe),
      source: 'bundled',
      variant: 'vulkan',
    })
  }
  candidates.push({
    path: join(app.getAppPath(), '..', '..', 'build', 'sd', key, exe),
    source: 'bundled',
    variant: 'vulkan',
  })
  candidates.push({
    path: join(app.getAppPath(), 'build', 'sd', key, exe),
    source: 'bundled',
    variant: 'vulkan',
  })
  return candidates
}

interface Running {
  proc: ChildProcess
  port: number
  backend: ImageBackend
  log: string[]
  modelId: string | null
  textDecoderId: string | null
}

let running: Running | null = null
let cached: ImageRuntimeStatus | null = null
let cachedAt = 0
const CACHE_MS = 30_000
/** Once a Vulkan compute pass fails, keep using CPU for the rest of the session. */
let cpuFallbackPreferred = false

function parseDevices(text: string): ImageDevice[] {
  const devices: ImageDevice[] = []
  for (const line of text.split(/\r?\n/)) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const kind = line.slice(0, tab).trim()
    const description = line.slice(tab + 1).trim()
    if (kind) devices.push({ kind, description })
  }
  return devices
}

interface ImageCudaManifestEntry {
  url?: string
  sha256?: string
  minSm?: number
  maxSm?: number
  sizeBytes?: number
}

function imageCudaManifestEntry(): ImageCudaManifestEntry | null {
  const key = imageRuntimeKey()
  const cloud = cachedRuntimePackages()?.cuda?.sd?.[key]
  if (cloud?.url && cloud.sha256) {
    return {
      url: cloud.url,
      sha256: cloud.sha256,
      ...(cloud.minSm !== undefined ? { minSm: cloud.minSm } : {}),
      ...(cloud.maxSm !== undefined ? { maxSm: cloud.maxSm } : {}),
      ...(cloud.sizeBytes !== undefined ? { sizeBytes: cloud.sizeBytes } : {}),
    }
  }
  const entry = (
    runtimeManifest.platforms as Record<
      string,
      { url?: string; sha256?: string; cuda?: ImageCudaManifestEntry } | undefined
    >
  )[key]
  return entry?.cuda ?? null
}

function canDownloadRuntime(): boolean {
  const key = imageRuntimeKey() as keyof typeof runtimeManifest.platforms
  const entry = (
    runtimeManifest.platforms as Record<string, { url?: string; sha256?: string } | undefined>
  )[key]
  return !!entry?.url && !!entry?.sha256
}

function cudaRuntimeCompatible(info: Awaited<ReturnType<typeof cudaSupport>>): {
  supported: boolean
  sizeBytes: number
} {
  const cudaEntry = imageCudaManifestEntry()
  const libs = cudaRuntimeEntry()
  if (
    !cudaEntry?.url ||
    !cudaEntry.sha256 ||
    !libs ||
    !cudaVersionAtLeast(info.driverCudaVersion, libs.minCuda) ||
    !pickCudaGpuVariant(info.gpus, [cudaEntry])
  ) {
    return { supported: false, sizeBytes: 0 }
  }
  const sizeBytes =
    (cudaEntry.sizeBytes ?? 0) + (cudaRuntimeInstalled() ? 0 : (libs.sizeBytes ?? 0))
  return { supported: true, sizeBytes }
}

function bestGpuDevice(
  devices: readonly ImageDevice[],
  gpus: Awaited<ReturnType<typeof cudaSupport>>['gpus'],
): ImageDevice | undefined {
  const gpuDevices = devices.filter((device) => !/^cpu$/i.test(device.kind))
  if (gpuDevices.length === 0) return undefined
  const scored = gpuDevices
    .map((device) => {
      const match = gpus.find(
        (gpu) =>
          device.description === gpu.name ||
          device.description.includes(gpu.name) ||
          gpu.name.includes(device.description),
      )
      return { device, memory: match?.memoryMiB ?? -1, sm: match?.sm ?? -1 }
    })
    .sort((a, b) => b.memory - a.memory || b.sm - a.sm)
  return scored[0]?.device
}

function emptyStatus(modelsDir = imageModelsDir()): ImageRuntimeStatus {
  return {
    available: false,
    path: '',
    source: 'missing',
    version: '',
    backend: 'cpu',
    devices: [],
    gpuDevice: null,
    running: false,
    port: DEFAULT_PORT,
    logTail: [],
    modelsDir,
    modelId: null,
    canDownload: canDownloadRuntime(),
    canDownloadCuda: false,
    cudaInstalled: false,
    cudaSizeBytes: 0,
  }
}

/** Resolve the binary and ask it which devices it can drive. */
export async function probeImageRuntime(force = false): Promise<ImageRuntimeStatus> {
  if (process.env.EASYOFFICE_E2E !== '1' && !force && cached && Date.now() - cachedAt < CACHE_MS) {
    return statusWithLive(cached)
  }
  const modelsDir = imageModelsDir()
  const cudaInfo = await cudaSupport()
  const cudaState = cudaRuntimeCompatible(cudaInfo)
  const cudaInstalled = existsSync(join(userImageRuntimeDir('cuda'), imageRuntimeExeName()))
  let found: { path: string; source: 'user' | 'bundled' } | undefined
  let chosen:
    | { candidate: ReturnType<typeof imageRuntimeCandidates>[number]; devices: ImageDevice[] }
    | undefined
  let fallback:
    | { candidate: ReturnType<typeof imageRuntimeCandidates>[number]; devices: ImageDevice[] }
    | undefined
  // Try every existing candidate in order: a broken user-downloaded binary
  // must not mask a working bundled runtime (and vice versa). Prefer a
  // candidate that sees a GPU; keep a CPU-only candidate as the fallback.
  for (const candidate of imageRuntimeCandidates()) {
    if (!candidate.path || !existsSync(candidate.path)) continue
    if (candidate.variant === 'cuda' && !cudaState.supported) continue
    let candidateDevices: ImageDevice[] = []
    for (const args of [['--list-devices'], ['--list-devices', '--backend', 'cpu']]) {
      try {
        const listed = await run(candidate.path, args, {
          timeout: 10_000,
          windowsHide: true,
          env: nativeRuntimeEnv(),
        })
        candidateDevices = parseDevices(`${listed.stdout}\n${listed.stderr}`)
      } catch {
        // binary cannot run on this machine (missing lib / incompatible ABI)
      }
      if (candidateDevices.length > 0) break
    }
    if (!found) found = candidate
    if (candidateDevices.length === 0) continue
    const gpu = bestGpuDevice(candidateDevices, cudaInfo.gpus)
    if (gpu) {
      chosen = { candidate, devices: candidateDevices }
      break
    }
    if (!fallback) fallback = { candidate, devices: candidateDevices }
  }
  const selected = chosen ?? fallback
  if (selected) {
    found = selected.candidate
  }
  if (!found) {
    cached = emptyStatus(modelsDir)
    cachedAt = Date.now()
    return statusWithLive(cached)
  }
  const devices = selected?.devices ?? []
  const version = await runtimeVersion(found.path).catch(() => '')
  const gpu = bestGpuDevice(devices, cudaInfo.gpus)
  const backend: ImageBackend = gpu ? (/^cuda/i.test(gpu.kind) ? 'cuda' : 'vulkan') : 'cpu'
  cached = {
    available: devices.length > 0,
    path: found.path,
    source: found.source,
    version,
    backend,
    devices,
    gpuDevice: gpu ? `${gpu.kind} · ${gpu.description}` : null,
    running: false,
    port: DEFAULT_PORT,
    logTail: [],
    modelsDir,
    modelId: null,
    canDownload: canDownloadRuntime(),
    canDownloadCuda: cudaState.supported,
    cudaInstalled,
    cudaSizeBytes: cudaState.sizeBytes,
  }
  cachedAt = Date.now()
  return statusWithLive(cached)
}

async function runtimeVersion(exe: string): Promise<string> {
  try {
    const help = await run(exe, ['--help'], {
      timeout: 10_000,
      windowsHide: true,
      env: nativeRuntimeEnv(),
    })
    const match = /commit\s+([0-9a-f]+)/i.exec(`${help.stdout}\n${help.stderr}`)
    return match?.[1] ?? ''
  } catch {
    // version is decorative; the device probe is what matters
    return ''
  }
}

function statusWithLive(base: ImageRuntimeStatus): ImageRuntimeStatus {
  if (!running) return { ...base, running: false, logTail: base.logTail, modelId: null }
  return {
    ...base,
    running: true,
    port: running.port,
    backend: running.backend,
    logTail: [...running.log],
    modelId: running.modelId,
  }
}

/** The model loaded by the running server, if any. */
export function loadedImageModelId(): string | null {
  return running?.modelId ?? null
}

export async function imageRuntimeStatus(): Promise<ImageRuntimeStatus> {
  if (!cached) return probeImageRuntime(true)
  return statusWithLive(cached)
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

async function pickImagePort(): Promise<number> {
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 12; port += 1) {
    if (await portFree(port)) return port
  }
  throw new Error('no free port for the local image runtime')
}

function pushLog(target: Running, chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (!line.trim()) continue
    target.log.push(line)
    if (target.log.length > LOG_LIMIT) target.log.splice(0, target.log.length - LOG_LIMIT)
  }
}

function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('local-image:changed')
  }
}

/** Kill a runtime child gracefully, then force it after a short grace period. */
function killChild(proc: ChildProcess): void {
  if (proc.exitCode !== null) return
  try {
    proc.kill()
  } catch {
    // already gone
  }
  const timer = setTimeout(() => {
    if (proc.exitCode !== null) return
    try {
      proc.kill('SIGKILL')
    } catch {
      // already gone
    }
  }, 3_000)
  timer.unref?.()
}

let startChain: Promise<unknown> = Promise.resolve()

function serializeStart<T>(task: () => Promise<T>): Promise<T> {
  const runTask = startChain.then(task, task)
  startChain = runTask.catch(() => undefined)
  return runTask
}

/** Start sd-server (optionally loading one model) and wait until /v1/models answers. */
export function startImageRuntime(
  modelId?: string,
  textDecoderId?: string,
  forceBackend?: ImageBackend,
): Promise<ImageRuntimeStatus> {
  return serializeStart(() => startImageRuntimeInner(modelId, textDecoderId, forceBackend))
}

async function startImageRuntimeInner(
  modelId?: string,
  textDecoderId?: string,
  forceBackend?: ImageBackend,
): Promise<ImageRuntimeStatus> {
  const decoderId =
    typeof textDecoderId === 'string' && textDecoderId.trim() ? textDecoderId.trim() : null
  let decoderFile: string | null = null
  if (decoderId) {
    if (!imageTextDecoderInstalled(decoderId)) throw new Error('文字解码器尚未安装：' + decoderId)
    decoderFile = imageTextDecoderFile(decoderId)
    if (!decoderFile) throw new Error('文字解码器文件不存在：' + decoderId)
  }
  if (running) {
    if (
      (running.modelId ?? null) === (modelId ?? null) &&
      (running.textDecoderId ?? null) === decoderId
    ) {
      return statusWithLive(cached ?? (await probeImageRuntime(true)))
    }
    // switching models restarts the server: weights are loaded once per process
    stopImageRuntime()
  }
  if (modelId && !imageModelInstalled(modelId)) throw new Error('模型尚未下载完成')
  const status = await probeImageRuntime(true)
  if (!status.available) throw new Error('本地图片生成运行时不可用（未随附或无法启动）')
  mkdirSync(status.modelsDir, { recursive: true })

  const trySpawn = async (backend: ImageBackend): Promise<Running> => {
    const port = await pickImagePort()
    const args = [
      '--listen-ip',
      readLanConfig().imageShare ? '0.0.0.0' : '127.0.0.1',
      '--listen-port',
      String(port),
      '--model-dir',
      status.modelsDir,
    ]
    if (backend === 'cpu') args.push('--backend', 'cpu')
    if (modelId) args.push(...imageModelArgs(modelId, decoderFile))
    const proc = spawn(status.path, args, {
      cwd: join(status.path, '..'),
      windowsHide: true,
      env: nativeRuntimeEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const record: Running = {
      proc,
      port,
      backend,
      log: [],
      modelId: modelId ?? null,
      textDecoderId: decoderId,
    }
    proc.stdout?.on('data', (chunk: Buffer) => pushLog(record, chunk.toString()))
    proc.stderr?.on('data', (chunk: Buffer) => pushLog(record, chunk.toString()))
    running = record
    proc.once('exit', () => {
      if (running === record) {
        running = null
        broadcast()
      }
    })
    // Model loading can take much longer than a few seconds, especially from
    // disk or when falling back to CPU; wait up to 60 s before declaring failure.
    const deadline = Date.now() + 60_000
    let ready = false
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) break
      try {
        const res = await fetch(`http://127.0.0.1:${port}/v1/models`, {
          signal: AbortSignal.timeout(1000),
        })
        if (res.ok) {
          ready = true
          break
        }
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    if (!ready) {
      if (running === record) running = null
      killChild(proc)
      throw new Error(
        `本地图片生成运行时启动失败${record.log.length ? `: ${record.log.slice(-2).join(' | ')}` : ''}`,
      )
    }
    return record
  }

  // A GPU listed by the probe can still fail during model load (OOM, broken
  // driver, unsupported op): retry once on the CPU backend automatically.
  const attempts: ImageBackend[] = forceBackend
    ? [forceBackend]
    : cpuFallbackPreferred || status.backend === 'cpu'
      ? ['cpu']
      : status.backend === 'cuda'
        ? ['cuda', 'cpu']
        : ['vulkan', 'cpu']
  let lastError: Error | null = null
  for (const attempt of attempts) {
    try {
      await trySpawn(attempt)
      lastError = null
      break
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  if (lastError) throw lastError
  broadcast()
  return statusWithLive(cached ?? emptyStatus(status.modelsDir))
}

/** What this machine advertises for LAN sharing of the running image model. */
export function imageServiceInfo(): LanImageService | null {
  if (!running || !running.modelId) return null
  const label =
    listImageModels().find((model) => model.id === running?.modelId)?.label ?? running.modelId
  return { port: running.port, modelId: running.modelId, label }
}

/** Restart the running sd-server after the LAN-share bind setting changes. */
export async function restartImageRuntimeForLanShare(): Promise<void> {
  const modelId = loadedImageModelId()
  if (!modelId) return
  const textDecoderId = running?.textDecoderId ?? undefined
  stopImageRuntime()
  await startImageRuntime(modelId, textDecoderId)
}

export function stopImageRuntime(): void {
  const current = running
  running = null
  if (current) killChild(current.proc)
  broadcast()
}

export interface ImageActiveConfig {
  modelId: string
  /** start the default image model automatically when the app launches */
  autoStart: boolean
}

function imageActivePath(): string {
  return join(app.getPath('userData'), 'models', 'image', 'active.json')
}

export function readImageActiveConfig(): ImageActiveConfig {
  try {
    const raw = JSON.parse(readFileSync(imageActivePath(), 'utf8')) as {
      modelId?: unknown
      autoStart?: unknown
    }
    return {
      modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
      autoStart: raw.autoStart === true,
    }
  } catch {
    return { modelId: '', autoStart: false }
  }
}

function writeImageActiveConfig(next: ImageActiveConfig): void {
  const path = imageActivePath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(next, null, 2), 'utf8')
}

/** Remember the default image model; an empty string clears the choice. */
export function setImageDefaultModel(modelId: string): string {
  const clean = typeof modelId === 'string' ? modelId.trim() : ''
  if (clean && !/^[A-Za-z0-9._-]+$/.test(clean)) throw new Error('invalid model id')
  writeImageActiveConfig({ ...readImageActiveConfig(), modelId: clean })
  return clean
}

export function setImageAutoStart(enabled: boolean): boolean {
  const value = enabled === true
  writeImageActiveConfig({ ...readImageActiveConfig(), autoStart: value })
  return value
}

/** On launch, start the configured default image model when the switch is on. */
export async function autoStartImageModel(): Promise<void> {
  const config = readImageActiveConfig()
  if (!config.autoStart || !config.modelId) return
  if (!listImageModels().some((model) => model.id === config.modelId && model.installed)) return
  try {
    await startImageRuntime(config.modelId)
  } catch (error) {
    console.warn(
      `[local-image] autostart failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export interface ImageGenerateRequest {
  prompt: string
  negativePrompt?: string
  width: number
  height: number
  steps?: number
  seed?: number
  modelId?: string
  /** optional reference image as a data URL; switches generation to img2img */
  referenceImage?: string
  /** 0..1 img2img denoising strength; lower keeps the reference closer */
  referenceStrength?: number
  /** optional standalone text decoder model id (replaces the model's llm file) */
  textDecoderId?: string
}

export interface ImageGenerateResult {
  dataUrl: string
  width: number
  height: number
  modelId: string
}

let activeGeneration: AbortController | null = null
let activeGenerationLocal = false

/** POST JSON to sd-server (local or LAN peer) with no client timeout. */
function postJsonToRuntime(
  host: string,
  port: number,
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const request = httpRequest(
      {
        host,
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        let data = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          data += chunk
        })
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: data }))
        response.on('error', reject)
      },
    )
    request.on('error', reject)
    signal.addEventListener('abort', () => request.destroy(new Error('aborted')), { once: true })
    request.end(payload)
  })
}

function safeImageSize(value: unknown, label: string): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN
  if (!Number.isFinite(numeric) || numeric < 64 || numeric > 2048) {
    throw new Error(`${label} must be between 64 and 2048 pixels`)
  }
  // diffusion models work on 64-pixel latent tiles
  return Math.round(numeric / 64) * 64
}

/**
 * Generate one picture with the local sd-server. Only the image editor may call
 * this (guarded in the IPC layer): it starts the runtime with an installed image
 * model when needed and posts to the server's A1111-compatible txt2img endpoint.
 */
export async function generateLocalImage(
  request: ImageGenerateRequest,
): Promise<ImageGenerateResult> {
  if (activeGeneration) throw new Error('已有一张图片正在本地生成，请等待完成或取消')
  const prompt = (request.prompt ?? '').trim()
  if (!prompt) throw new Error('请输入图片描述（提示词）')
  const reference = typeof request.referenceImage === 'string' ? request.referenceImage.trim() : ''
  if (reference) {
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(reference)) {
      throw new Error('参考图格式不支持（需要图片数据）')
    }
    if (reference.length > 32 * 1024 * 1024) {
      throw new Error('参考图文件过大（上限约 24 MB）')
    }
  }
  const referenceStrength = reference
    ? Math.min(
        1,
        Math.max(
          0,
          Number.isFinite(Number(request.referenceStrength))
            ? Number(request.referenceStrength)
            : 0.6,
        ),
      )
    : 0
  const width = safeImageSize(request.width, '宽度')
  const height = safeImageSize(request.height, '高度')
  const requestedSteps =
    request.steps !== undefined && Number.isFinite(Number(request.steps))
      ? Math.min(60, Math.max(1, Math.round(Number(request.steps))))
      : null
  const seed = Number.isFinite(Number(request.seed)) ? Math.trunc(Number(request.seed)) : -1
  const installed = listImageModels().filter((model) => model.installed)
  const lanCandidates = lanImageModels()
  let remote =
    request.modelId && request.modelId.startsWith('lan:')
      ? findLanImageModel(request.modelId)
      : null
  if (request.modelId && request.modelId.startsWith('lan:') && !remote) {
    throw new Error('局域网中的生图模型不可用（可能已离线或未开启检测）')
  }
  if (request.modelId && !remote && !installed.some((model) => model.id === request.modelId)) {
    throw new Error('所选本地生图模型尚未下载，请先在 设置 → 本地模型 → 生图模型 中下载')
  }
  const savedDefault = readImageActiveConfig().modelId
  const modelId =
    request.modelId ??
    (installed.some((model) => model.id === savedDefault) ? savedDefault : undefined) ??
    loadedImageModelId() ??
    installed[0]?.id ??
    lanCandidates[0]?.id
  if (!remote && modelId && modelId.startsWith('lan:')) {
    remote = findLanImageModel(modelId)
    if (!remote) throw new Error('局域网中的生图模型不可用（可能已离线或未开启检测）')
  }
  if (!modelId) {
    throw new Error(
      '尚未安装本地生图模型：请先到 设置 → 图片模型 → 本地图片模型 下载或导入；或在 API 页开启局域网模型检测',
    )
  }
  let host = '127.0.0.1'
  let port = remote?.port ?? 0
  let steps = requestedSteps ?? 20
  const requestedDecoder =
    !remote && typeof request.textDecoderId === 'string' && request.textDecoderId.trim()
      ? request.textDecoderId.trim()
      : null
  if (remote) {
    host = remote.ip
  } else {
    if (
      running &&
      (running.modelId !== modelId || (running.textDecoderId ?? null) !== requestedDecoder)
    ) {
      stopImageRuntime()
    }
    if (!running) await startImageRuntime(modelId!, requestedDecoder ?? undefined)
    port = running?.port ?? 0
    if (!port) throw new Error('本地生图运行时未能启动')
    // CPU-only machines are slow: default to fewer steps unless the caller chose one
    steps = requestedSteps ?? (running?.backend === 'cpu' ? 8 : 20)
  }
  const controller = new AbortController()
  activeGeneration = controller
  activeGenerationLocal = !remote
  const requestOnce = async (): Promise<ImageGenerateResult> => {
    const response = await postJsonToRuntime(
      host,
      port,
      reference ? '/sdapi/v1/img2img' : '/sdapi/v1/txt2img',
      {
        prompt,
        negative_prompt: (request.negativePrompt ?? '').trim(),
        width,
        height,
        steps,
        seed,
        batch_size: 1,
        ...(reference ? { init_images: [reference], denoising_strength: referenceStrength } : {}),
      },
      controller.signal,
    )
    if (response.status < 200 || response.status >= 300) {
      const detail = response.body.slice(0, 300)
      const log = running?.log.slice(-4).join(' | ') ?? ''
      throw new Error(
        `本地生图失败（HTTP ${response.status}）${detail ? `: ${detail}` : ''}${log ? ` · 日志: ${log}` : ''}`,
      )
    }
    let body: { images?: unknown; data?: Array<{ b64_json?: unknown }> }
    try {
      body = JSON.parse(response.body) as typeof body
    } catch {
      throw new Error('本地生图返回了无法解析的响应')
    }
    const first = Array.isArray(body.images)
      ? body.images[0]
      : Array.isArray(body.data)
        ? body.data[0]?.b64_json
        : undefined
    if (typeof first !== 'string' || !first) throw new Error('本地生图没有返回图片')
    const mime = first.startsWith('iVBOR') ? 'image/png' : 'image/jpeg'
    return { dataUrl: `data:${mime};base64,${first}`, width, height, modelId: modelId! }
  }
  try {
    try {
      return await requestOnce()
    } catch (error) {
      if (controller.signal.aborted) throw error
      const text = error instanceof Error ? error.message : String(error)
      // A GPU can pass the probe yet fail during sampling (broken driver /
      // unsupported kernel). Retry this picture once on the CPU backend.
      if (
        !remote &&
        (running?.backend === 'vulkan' || running?.backend === 'cuda') &&
        isImageComputeFailure(text)
      ) {
        stopImageRuntime()
        await startImageRuntime(modelId!, requestedDecoder ?? undefined, 'cpu')
        port = running?.port ?? 0
        if (!port) throw error
        // this retry runs on the forced CPU backend
        steps = requestedSteps ?? 8
        cpuFallbackPreferred = true
        return await requestOnce()
      }
      throw error
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('已取消生成', { cause: error })
    throw error
  } finally {
    if (activeGeneration === controller) activeGeneration = null
  }
}

export function cancelLocalImageGeneration(): void {
  const active = activeGeneration
  if (!active) return
  const wasLocal = activeGenerationLocal
  active.abort()
  // the A1111 endpoint has no cancel call, so stop the local server to end the run
  if (wasLocal) stopImageRuntime()
}

/** True while a local picture is being generated (used before swapping runtimes). */
export function isLocalImageGenerating(): boolean {
  return activeGeneration !== null
}
