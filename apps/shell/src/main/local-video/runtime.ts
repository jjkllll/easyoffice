import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { probeImageRuntime, stopImageRuntime } from '../local-image/runtime'
import { nativeRuntimeEnv } from '../native-env'
import type {
  LocalVideoGenerateRequest,
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoRuntimeStatus,
  LocalVideoSelfCheck,
  VideoSlotId,
} from '../../shared/local-video-api'
import {
  missingVideoComponents,
  readVideoConfig,
  videoRootDir,
  listVideoLoras,
  managedPathForFileId,
} from './config'

const DEFAULT_PORT = 18334
const LOG_LIMIT = 80
const START_TIMEOUT_MS = 20_000

interface VideoRunning {
  proc: ReturnType<typeof spawn>
  port: number
  backend: 'cuda' | 'vulkan' | 'cpu'
  log: string[]
  recipes: string[]
  recipeSupported: boolean
}

let running: VideoRunning | null = null
let knownRecipes: string[] = []
let knownRecipeSupported: boolean | null = null
let runtimeListener: (() => void) | null = null
let progressListener: ((progress: LocalVideoJobProgress) => void) | null = null
let activeGeneration: { controller: AbortController; jobId: string | null } | null = null

export function setVideoRuntimeListener(listener: (() => void) | null): void {
  runtimeListener = listener
}

export function setVideoProgressListener(
  listener: ((progress: LocalVideoJobProgress) => void) | null,
): void {
  progressListener = listener
}

function notifyRuntime(): void {
  runtimeListener?.()
}

function emitProgress(progress: LocalVideoJobProgress): void {
  progressListener?.(progress)
}

function pushLog(target: VideoRunning, chunk: string): void {
  for (const line of chunk.split(/\r?\n/)) {
    if (!line.trim()) continue
    target.log.push(line)
    if (target.log.length > LOG_LIMIT) target.log.splice(0, target.log.length - LOG_LIMIT)
  }
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

async function pickPort(): Promise<number> {
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 16; port += 1) {
    if (await portFree(port)) return port
  }
  throw new Error('没有可用的本地视频运行时端口')
}

async function fetchJson(
  port: number,
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; payload: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init)
  let payload: Record<string, unknown>
  try {
    payload = (await res.json()) as Record<string, unknown>
  } catch {
    payload = {}
  }
  return { ok: res.ok, status: res.status, payload }
}

async function fetchRecipes(port: number): Promise<{ recipes: string[]; supported: boolean }> {
  const response = await fetchJson(port, '/sdcpp/v1/recipes')
  if (!response.ok) throw new Error(`读取视频 recipe 失败（HTTP ${response.status}）`)
  const list = Array.isArray(response.payload.recipes)
    ? (response.payload.recipes as unknown[])
        .map((item) =>
          item && typeof item === 'object' ? (item as Record<string, unknown>).id : '',
        )
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  return {
    recipes: list,
    supported: list.includes('minimax-h3-fl2va') || list.includes('minimax-h3-ref2va'),
  }
}

export async function videoRuntimeStatus(): Promise<LocalVideoRuntimeStatus> {
  const probe = await probeImageRuntime(false)
  return {
    available: probe.available,
    path: probe.path,
    source: probe.source,
    version: probe.version,
    backend: probe.backend,
    devices: probe.devices,
    gpuDevice: probe.gpuDevice,
    running: running !== null,
    port: running?.port ?? 0,
    logTail: running ? [...running.log] : [],
    recipeSupported: running ? running.recipeSupported : knownRecipeSupported,
    recipes: running ? [...running.recipes] : [...knownRecipes],
  }
}

export async function startVideoRuntime(): Promise<LocalVideoRuntimeStatus> {
  if (running) return videoRuntimeStatus()
  const probe = await probeImageRuntime(true)
  if (!probe.available) {
    throw new Error('本地视频生成运行时不可用（未随包提供 sd-server 或无法启动）')
  }
  // A H3 video model and a local image model should not compete for memory.
  stopImageRuntime()
  const modelsRoot = videoRootDir()
  mkdirSync(modelsRoot, { recursive: true })
  const port = await pickPort()
  const args = [
    '--listen-ip',
    '127.0.0.1',
    '--listen-port',
    String(port),
    '--model-dir',
    modelsRoot,
  ]
  if (probe.backend === 'cpu') args.push('--backend', 'cpu')
  const proc = spawn(probe.path, args, {
    cwd: join(probe.path, '..'),
    windowsHide: true,
    env: nativeRuntimeEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const record: VideoRunning = {
    proc,
    port,
    backend: probe.backend,
    log: [],
    recipes: [],
    recipeSupported: false,
  }
  proc.stdout?.on('data', (chunk: Buffer) => pushLog(record, chunk.toString()))
  proc.stderr?.on('data', (chunk: Buffer) => pushLog(record, chunk.toString()))
  proc.once('exit', () => {
    if (running === record) {
      running = null
      notifyRuntime()
    }
  })
  running = record
  const deadline = Date.now() + START_TIMEOUT_MS
  let ready = false
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break
    try {
      const result = await fetchRecipes(port)
      record.recipes = result.recipes
      record.recipeSupported = result.supported
      knownRecipes = result.recipes
      knownRecipeSupported = result.supported
      ready = true
      break
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  if (!ready) {
    stopVideoRuntime()
    throw new Error(
      `本地视频运行时启动失败${record.log.length ? `: ${record.log.slice(-2).join(' | ')}` : ''}`,
    )
  }
  notifyRuntime()
  return videoRuntimeStatus()
}

export function stopVideoRuntime(): void {
  const current = running
  running = null
  if (current && current.proc.exitCode === null) {
    try {
      current.proc.kill()
    } catch {
      // already gone
    }
  }
  notifyRuntime()
}

export async function selfCheckVideoRuntime(): Promise<LocalVideoSelfCheck> {
  const checks: LocalVideoSelfCheck['checks'] = []
  const probe = await probeImageRuntime(false)
  checks.push({
    id: 'runtime',
    label: 'sd-server 运行时',
    ok: probe.available,
    detail: probe.available ? `${probe.path}（${probe.backend}）` : '未找到可用的 sd-server',
  })
  let runtime = await videoRuntimeStatus()
  if (probe.available) {
    try {
      if (!running) runtime = await startVideoRuntime()
      const recipeResult = running
        ? { recipes: running.recipes, supported: running.recipeSupported }
        : await fetchRecipes(runtime.port)
      checks.push({
        id: 'h3-recipes',
        label: 'MiniMax H3 recipe',
        ok: recipeResult.supported,
        detail: recipeResult.supported
          ? `已发现 ${recipeResult.recipes.filter((id) => id.startsWith('minimax-h3-')).join(', ')}`
          : '当前运行时没有 MiniMax H3 recipe',
      })
      if (running) {
        const files = await fetchJson(running.port, '/sdcpp/v1/model-files')
        const ids = Array.isArray(files.payload.files)
          ? (files.payload.files as unknown[])
              .map((item) =>
                item && typeof item === 'object' ? (item as Record<string, unknown>).id : '',
              )
              .filter((id): id is string => typeof id === 'string')
          : []
        const config = readVideoConfig()
        const missing = missingVideoComponents(config)
        checks.push({
          id: 'components',
          label: '组件完整性',
          ok: missing.length === 0,
          detail: missing.length === 0 ? '必选组件与 VAE/TAE 已就绪' : missing.join('；'),
        })
        const selectedMissing = Object.values(config.slots).filter((fileId) => {
          if (!fileId) return false
          const path = managedPathForFileId(fileId)
          // A missing optional component is reported by the components check; only
          // existing files need to be recognized by the runtime's model-files list.
          if (!path || !existsSync(path)) return false
          return !ids.includes(fileId)
        })
        checks.push({
          id: 'model-files',
          label: '运行时模型文件识别',
          ok: selectedMissing.length === 0,
          detail:
            selectedMissing.length === 0
              ? '所选文件均可被运行时识别'
              : `未识别：${selectedMissing.join(', ')}`,
        })
        const loras = listVideoLoras()
        checks.push({
          id: 'loras',
          label: 'LoRA 目录',
          ok: true,
          detail: `已发现 ${loras.length} 个 LoRA`,
        })
      }
      runtime = await videoRuntimeStatus()
    } catch (error) {
      checks.push({
        id: 'runtime-start',
        label: '运行时启动',
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
      runtime = await videoRuntimeStatus()
    }
  }
  return { ok: checks.every((check) => check.ok), checks, runtime }
}

function finiteNumber(value: unknown, fallback: number): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

export async function generateLocalVideo(
  request: LocalVideoGenerateRequest,
): Promise<LocalVideoGenerateResult> {
  if (activeGeneration) throw new Error('已有视频生成任务正在运行')
  const prompt = String(request.prompt ?? '').trim()
  if (!prompt) throw new Error('请输入视频提示词')
  const config = readVideoConfig()
  const missing = missingVideoComponents(config)
  if (missing.length > 0) {
    throw new Error(`视频组件未配置完整：${missing.join('；')}`)
  }
  const initImage = typeof request.initImage === 'string' ? request.initImage.trim() : ''
  const endImage = typeof request.endImage === 'string' ? request.endImage.trim() : ''
  const refImages = Array.isArray(request.refImages)
    ? request.refImages.filter(
        (value): value is string => typeof value === 'string' && value.length > 0,
      )
    : []
  if (refImages.length > 0 && (initImage || endImage)) {
    throw new Error('参考图模式不能同时使用首帧/尾帧')
  }
  if (!running) await startVideoRuntime()
  if (!running) throw new Error('本地视频运行时启动失败')
  const port = running.port
  const slotModels: Partial<Record<VideoSlotId, string>> = {}
  for (const [slotId, fileId] of Object.entries(config.slots)) {
    const path = fileId ? managedPathForFileId(fileId) : null
    if (path && existsSync(path)) slotModels[slotId as VideoSlotId] = fileId
  }
  const knownLoras = new Map(listVideoLoras().map((lora) => [lora.id, lora]))
  const loras = (request.loras ?? []).flatMap((item) => {
    if (typeof item.id !== 'string' || !knownLoras.has(item.id)) return []
    const multiplier = Number.isFinite(Number(item.multiplier)) ? Number(item.multiplier) : 1
    return [{ path: item.id.replace(/^loras\//, ''), multiplier }]
  })
  const width = clamp((finiteNumber(request.width, 1344) / 32) * 32, 64, 4096)
  const height = clamp((finiteNumber(request.height, 768) / 32) * 32, 64, 4096)
  const videoFrames = clamp(finiteNumber(request.videoFrames, 56), 5, 4096)
  const fps = clamp(finiteNumber(request.fps, 24), 1, 40)
  const steps =
    request.steps !== undefined ? clamp(finiteNumber(request.steps, 20), 1, 1000) : undefined
  const body: Record<string, unknown> = {
    prompt,
    ...(request.negativePrompt?.trim() ? { negative_prompt: request.negativePrompt.trim() } : {}),
    width,
    height,
    video_frames: videoFrames,
    fps,
    seed: request.seed !== undefined ? finiteNumber(request.seed, -1) : -1,
    ...(steps !== undefined ? { sample_params: { sample_steps: steps } } : {}),
    model: { recipe: config.recipe, models: slotModels },
    ...(initImage ? { init_image: initImage } : {}),
    ...(endImage ? { end_image: endImage } : {}),
    ...(refImages.length > 0 ? { ref_images: refImages } : {}),
    ...(loras.length > 0 ? { lora: loras } : {}),
    preview: 'none',
    output_format: request.outputFormat ?? 'webm',
  }
  const controller = new AbortController()
  let jobId: string
  activeGeneration = { controller, jobId: null }
  try {
    const submit = await fetch(`http://127.0.0.1:${port}/sdcpp/v1/vid_gen`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const submitted = (await submit.json().catch(() => ({}))) as Record<string, unknown>
    if (!submit.ok) {
      const error = submitted.error as { message?: unknown } | string | undefined
      const message =
        typeof error === 'string'
          ? error
          : typeof error?.message === 'string'
            ? error.message
            : `视频任务提交失败（HTTP ${submit.status}）`
      throw new Error(message)
    }
    jobId = typeof submitted.id === 'string' ? submitted.id : ''
    if (!jobId) throw new Error('视频运行时没有返回任务标识')
    activeGeneration = { controller, jobId }
    emitProgress({ phase: 'running', stage: 'queued' })
    for (;;) {
      if (controller.signal.aborted) {
        await fetch(`http://127.0.0.1:${port}/sdcpp/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
          method: 'POST',
        }).catch(() => undefined)
        throw new Error('已取消生成')
      }
      let job: Record<string, unknown>
      try {
        const poll = await fetch(
          `http://127.0.0.1:${port}/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`,
          { signal: controller.signal },
        )
        job = (await poll.json()) as Record<string, unknown>
        if (!poll.ok) {
          const error = job.error as { message?: unknown } | string | undefined
          throw new Error(
            typeof error === 'string'
              ? error
              : typeof error?.message === 'string'
                ? error.message
                : `查询视频任务失败（HTTP ${poll.status}）`,
          )
        }
      } catch (error) {
        if (controller.signal.aborted) throw new Error('已取消生成', { cause: error })
        throw error
      }
      const status = typeof job.status === 'string' ? job.status : ''
      const progress = (job.progress ?? {}) as Record<string, unknown>
      if (status === 'completed') {
        const result = (job.result ?? {}) as Record<string, unknown>
        const b64 = typeof result.b64_json === 'string' ? result.b64_json : ''
        if (!b64) throw new Error('视频生成完成但没有返回视频数据')
        emitProgress({ phase: 'done' })
        return {
          dataUrl: `data:${typeof result.mime_type === 'string' ? result.mime_type : 'video/webm'};base64,${b64}`,
          mimeType: typeof result.mime_type === 'string' ? result.mime_type : 'video/webm',
          outputFormat:
            typeof result.output_format === 'string'
              ? result.output_format
              : (body.output_format as string),
          fps: finiteNumber(result.fps, fps),
          frameCount: finiteNumber(result.frame_count, videoFrames),
        }
      }
      if (status === 'failed' || status === 'cancelled') {
        const error = job.error as { message?: unknown } | undefined
        const message =
          typeof error?.message === 'string' && error.message
            ? error.message
            : status === 'cancelled'
              ? '视频生成已取消'
              : '视频生成失败'
        emitProgress({ phase: status === 'cancelled' ? 'cancelled' : 'error', message })
        throw new Error(message)
      }
      emitProgress({
        phase: 'running',
        stage: typeof progress.stage === 'string' ? progress.stage : status || 'queued',
        detail: typeof progress.detail === 'string' ? progress.detail : undefined,
        completed: typeof progress.completed === 'number' ? progress.completed : null,
        total: typeof progress.total === 'number' ? progress.total : null,
        elapsedMs: typeof progress.elapsed_ms === 'number' ? progress.elapsed_ms : undefined,
      })
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
  } catch (error) {
    if (controller.signal.aborted) {
      emitProgress({ phase: 'cancelled', message: '已取消生成' })
      throw new Error('已取消生成', { cause: error })
    }
    emitProgress({
      phase: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    if (activeGeneration?.controller === controller) activeGeneration = null
  }
}

export function cancelLocalVideoGeneration(): void {
  activeGeneration?.controller.abort()
}
