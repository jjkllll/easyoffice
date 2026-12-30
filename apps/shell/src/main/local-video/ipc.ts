import { BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { isImageView } from '../../../../image/src/main/image-main'
import type {
  LocalVideoGenerateRequest,
  LocalVideoJobProgress,
  LocalVideoDownloadProgress,
} from '../../shared/local-video-api'
import { LORA_FILE_EXTENSIONS, VIDEO_FILE_EXTENSIONS } from './catalog'
import {
  importVideoComponent,
  importVideoLora,
  removeVideoFile,
  removeVideoLora,
  resetRecommendedVideoConfig,
  selectVideoComponent,
  setVideoRecipe,
} from './config'
import {
  cancelVideoDownload,
  downloadRecommendedVideoBundle,
  downloadVideoComponent,
  setVideoDownloadProgressListener,
} from './download'
import {
  cancelLocalVideoGeneration,
  generateLocalVideo,
  selfCheckVideoRuntime,
  setVideoProgressListener,
  setVideoRuntimeListener,
  startVideoRuntime,
  stopVideoRuntime,
} from './runtime'
import { getLocalVideoState } from './service'

let registered = false

function broadcast(channel: string, payload?: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

function notifyChanged(): void {
  broadcast('local-video:changed')
}

async function pickFile(
  event: Electron.IpcMainInvokeEvent,
  filters: Electron.FileFilter[],
): Promise<string> {
  const win = BrowserWindow.fromWebContents(event.sender)
  const picked = await dialog.showOpenDialog(win ?? (undefined as never), {
    properties: ['openFile'],
    filters,
  })
  return picked.canceled ? '' : (picked.filePaths[0] ?? '')
}

function parseVideoGeneratePayload(raw: unknown): LocalVideoGenerateRequest {
  const payload = (raw ?? {}) as Partial<LocalVideoGenerateRequest>
  return {
    prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
    ...(typeof payload.negativePrompt === 'string'
      ? { negativePrompt: payload.negativePrompt }
      : {}),
    width: Number(payload.width),
    height: Number(payload.height),
    videoFrames: Number(payload.videoFrames),
    fps: Number(payload.fps),
    ...(payload.steps !== undefined ? { steps: Number(payload.steps) } : {}),
    ...(payload.seed !== undefined ? { seed: Number(payload.seed) } : {}),
    ...(typeof payload.initImage === 'string' && payload.initImage
      ? { initImage: payload.initImage }
      : {}),
    ...(typeof payload.endImage === 'string' && payload.endImage
      ? { endImage: payload.endImage }
      : {}),
    ...(Array.isArray(payload.refImages)
      ? {
          refImages: payload.refImages.filter(
            (value): value is string => typeof value === 'string' && value.length > 0,
          ),
        }
      : {}),
    ...(Array.isArray(payload.loras)
      ? {
          loras: payload.loras
            .filter((item) => item && typeof item === 'object')
            .map((item) => ({
              id: String(item.id ?? ''),
              multiplier: Number(item.multiplier ?? 1),
            })),
        }
      : {}),
    ...(typeof payload.outputFormat === 'string' &&
    ['webm', 'webp', 'avi', 'mp4'].includes(payload.outputFormat)
      ? { outputFormat: payload.outputFormat as 'webm' | 'webp' | 'avi' | 'mp4' }
      : {}),
  }
}

const VIDEO_PICK_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
}

export function registerLocalVideoIpc(): void {
  if (registered) return
  registered = true
  setVideoRuntimeListener(notifyChanged)
  setVideoProgressListener((progress: LocalVideoJobProgress) =>
    broadcast('local-video:progress', progress),
  )
  setVideoDownloadProgressListener((progress: LocalVideoDownloadProgress) =>
    broadcast('local-video:download-progress', progress),
  )

  ipcMain.handle('local-video:state', () => getLocalVideoState())
  ipcMain.handle('local-video:set-recipe', async (_event, recipe: unknown) => {
    setVideoRecipe(recipe)
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle(
    'local-video:select-component',
    async (_event, slotId: unknown, fileId: unknown) => {
      selectVideoComponent(slotId, fileId)
      notifyChanged()
      return getLocalVideoState()
    },
  )
  ipcMain.handle('local-video:reset-recommended', async () => {
    resetRecommendedVideoConfig()
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:import-component', async (event, slotId: unknown) => {
    const path = await pickFile(event, [
      { name: '视频模型组件', extensions: VIDEO_FILE_EXTENSIONS.map((ext) => ext.slice(1)) },
    ])
    if (!path) return getLocalVideoState()
    importVideoComponent(slotId, path)
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:remove-file', async (_event, fileId: unknown) => {
    removeVideoFile(fileId)
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:import-lora', async (event) => {
    const path = await pickFile(event, [
      { name: 'LoRA', extensions: LORA_FILE_EXTENSIONS.map((ext) => ext.slice(1)) },
    ])
    if (!path) return getLocalVideoState()
    importVideoLora(path)
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:remove-lora', async (_event, id: unknown) => {
    removeVideoLora(id)
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle(
    'local-video:download-component',
    async (_event, slotId: unknown, componentId: unknown) => {
      await downloadVideoComponent(slotId, componentId)
      notifyChanged()
      return getLocalVideoState()
    },
  )
  ipcMain.handle('local-video:download-recommended', async () => {
    await downloadRecommendedVideoBundle()
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:download-cancel', () => {
    cancelVideoDownload()
  })
  ipcMain.handle('local-video:runtime-start', async () => {
    await startVideoRuntime()
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:runtime-stop', async () => {
    stopVideoRuntime()
    notifyChanged()
    return getLocalVideoState()
  })
  ipcMain.handle('local-video:self-check', () => selfCheckVideoRuntime())
  ipcMain.handle('local-video:test-pick-image', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const picked = await dialog.showOpenDialog(win ?? (undefined as never), {
      title: '选择参考图片',
      properties: ['openFile'],
      filters: [
        {
          name: '图片',
          extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'],
        },
      ],
    })
    const path = picked.canceled ? '' : (picked.filePaths[0] ?? '')
    if (!path || !existsSync(path)) return null
    const stat = statSync(path)
    if (!stat.isFile()) return null
    if (stat.size > 24 * 1024 * 1024) throw new Error('参考图超过 24 MB 上限')
    const mime = VIDEO_PICK_IMAGE_MIME[extname(path).toLowerCase()]
    if (!mime) throw new Error('参考图格式不支持')
    return {
      name: basename(path),
      dataUrl: `data:${mime};base64,${readFileSync(path).toString('base64')}`,
    }
  })
  ipcMain.handle('local-video:test-generate', async (_event, raw: unknown) =>
    generateLocalVideo(parseVideoGeneratePayload(raw)),
  )
  ipcMain.handle('local-video:test-cancel', () => cancelLocalVideoGeneration())
  ipcMain.handle('local-video:test-save', async (event, raw: unknown) => {
    const payload = (raw ?? {}) as { dataUrl?: unknown; name?: unknown }
    const dataUrl = typeof payload.dataUrl === 'string' ? payload.dataUrl : ''
    const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl)
    if (!match) throw new Error('没有可保存的视频数据')
    const mime = match[1]!.toLowerCase()
    const ext = mime.includes('mp4')
      ? 'mp4'
      : mime.includes('webp')
        ? 'webp'
        : mime.includes('avi') || mime.includes('msvideo')
          ? 'avi'
          : 'webm'
    const suggested =
      typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : `AI视频-${Date.now()}.${ext}`
    const win = BrowserWindow.fromWebContents(event.sender)
    const target = await dialog.showSaveDialog(win ?? (undefined as never), {
      title: '保存视频',
      defaultPath: suggested,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    })
    if (target.canceled || !target.filePath) return null
    writeFileSync(target.filePath, Buffer.from(match[2]!, 'base64'))
    return target.filePath
  })
  ipcMain.handle('local-video:generate', async (event, raw: unknown) => {
    if (!isImageView(event.sender.id)) throw new Error('本地视频模型仅可在图片界面中调用')
    return generateLocalVideo(parseVideoGeneratePayload(raw))
  })
  ipcMain.handle('local-video:generate-cancel', (event) => {
    if (isImageView(event.sender.id)) cancelLocalVideoGeneration()
  })
}
