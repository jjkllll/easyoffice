import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { downloadResumable } from '../resumable-download'
import { huggingFaceDownloadRoutes, rankRoutesBySpeed } from '../download-routes'
import type { LocalVideoDownloadProgress, VideoSlotId } from '../../shared/local-video-api'
import { catalogFileById } from './catalog'
import { catalogFileTarget, videoRootDir } from './config'

let active: { controller: AbortController; key: string } | null = null
let progressListener: ((progress: LocalVideoDownloadProgress) => void) | null = null

export function setVideoDownloadProgressListener(
  listener: ((progress: LocalVideoDownloadProgress) => void) | null,
): void {
  progressListener = listener
}

function emit(progress: LocalVideoDownloadProgress): void {
  progressListener?.(progress)
}

function digestOf(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function installed(path: string, sizeBytes: number): boolean {
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size === sizeBytes
  } catch {
    return false
  }
}

async function downloadOne(
  slotId: VideoSlotId,
  componentId: string,
  controller: AbortController,
): Promise<void> {
  const file = catalogFileById(componentId)
  if (!file || file.slotId !== slotId) throw new Error('未知的视频模型组件文件')
  const target = catalogFileTarget(file)
  mkdirSync(join(videoRootDir(), target.category), { recursive: true })
  if (installed(target.path, file.sizeBytes)) {
    emit({
      slotId,
      componentId,
      fileName: file.fileName,
      phase: 'done',
      received: file.sizeBytes,
      total: file.sizeBytes,
    })
    return
  }
  const candidates = await rankRoutesBySpeed(huggingFaceDownloadRoutes(file.repo, file.remotePath))
  const failures: string[] = []
  for (const candidate of candidates) {
    if (controller.signal.aborted) throw new Error('已取消下载')
    try {
      const bytes = await downloadResumable(candidate.url, target.path, {
        signal: controller.signal,
        baseBytes: 0,
        modelBytes: file.sizeBytes,
        onProgress: (progress) =>
          emit({
            slotId,
            componentId,
            fileName: file.fileName,
            phase: 'download',
            received: progress.received,
            total: file.sizeBytes,
          }),
      })
      if (!installed(target.path, file.sizeBytes)) {
        throw new Error(`大小不符（${bytes}/${file.sizeBytes} 字节）`)
      }
      emit({
        slotId,
        componentId,
        fileName: file.fileName,
        phase: 'verifying',
        received: file.sizeBytes,
        total: file.sizeBytes,
      })
      const actual = await digestOf(target.path)
      if (actual !== file.sha256) {
        rmSync(target.path, { force: true })
        rmSync(`${target.path}.part`, { force: true })
        throw new Error('sha256 校验失败')
      }
      emit({
        slotId,
        componentId,
        fileName: file.fileName,
        phase: 'done',
        received: file.sizeBytes,
        total: file.sizeBytes,
      })
      return
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error('已取消下载', { cause: error })
      }
      failures.push(
        `${candidate.label}: ${error instanceof Error ? error.message : String(error)}`.slice(
          0,
          100,
        ),
      )
    }
  }
  throw new Error(`${file.fileName} 下载失败（${failures.join(' · ')}）`)
}

async function runDownload(
  key: string,
  files: Array<{ slotId: VideoSlotId; componentId: string }>,
): Promise<void> {
  if (active) throw new Error('已有视频模型文件正在下载')
  const controller = new AbortController()
  active = { controller, key }
  const total = files.reduce(
    (sum, item) => sum + (catalogFileById(item.componentId)?.sizeBytes ?? 0),
    0,
  )
  let completed = 0
  try {
    for (const item of files) {
      if (controller.signal.aborted) throw new Error('已取消下载')
      const file = catalogFileById(item.componentId)
      if (!file) continue
      const before = completed
      const previous = progressListener
      const offset = before
      progressListener = (progress) => {
        previous?.({
          ...progress,
          received: offset + progress.received,
          total,
        })
      }
      try {
        await downloadOne(item.slotId, item.componentId, controller)
      } finally {
        progressListener = previous
      }
      completed += file.sizeBytes
    }
    emit({ phase: 'done', received: total, total })
  } catch (error) {
    const cancelled = controller.signal.aborted
    const message = error instanceof Error ? error.message : String(error)
    emit({
      phase: cancelled ? 'cancelled' : 'error',
      received: completed,
      total,
      error: message,
    })
    if (cancelled) throw new Error('已取消下载', { cause: error })
    throw error
  } finally {
    if (active?.controller === controller) active = null
  }
}

export async function downloadVideoComponent(slotId: unknown, componentId: unknown): Promise<void> {
  const id = typeof slotId === 'string' ? (slotId as VideoSlotId) : null
  const component = typeof componentId === 'string' ? componentId : ''
  const file = catalogFileById(component)
  if (!id || !file || file.slotId !== id) throw new Error('只能下载当前组件的预设文件')
  await runDownload(component, [{ slotId: id, componentId: component }])
}

export async function downloadRecommendedVideoBundle(): Promise<void> {
  const files = [
    { slotId: 'diffusion_model' as const, componentId: 'diffusion_model:fl2va-q4' },
    { slotId: 'llm' as const, componentId: 'llm:qwen32-q2' },
    { slotId: 'vae' as const, componentId: 'vae:video-vae' },
    { slotId: 'audio_vae' as const, componentId: 'audio_vae:audio-vae' },
  ]
  await runDownload('recommended', files)
}

export function cancelVideoDownload(): void {
  active?.controller.abort()
}

export function videoDownloadActive(): boolean {
  return active !== null
}
