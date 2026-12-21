import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import {
  autoStartImageModel,
  cancelLocalImageGeneration,
  generateLocalImage,
  imageRuntimeStatus,
  loadedImageModelId,
  probeImageRuntime,
  readImageActiveConfig,
  setImageAutoStart,
  setImageDefaultModel,
  startImageRuntime,
  stopImageRuntime,
  type ImageGenerateRequest,
} from './runtime'
import { isImageView } from '../../../../image/src/main/image-main'
import {
  cancelImageModelDownload,
  downloadImageModel,
  listImageModels,
  registerImportedImageModel,
  removeImageModel,
  type ImageModelProgress,
} from './models'
import { fetchImageRuntime, type RuntimeFetchProgress } from './runtime-fetch'

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

// Latest image-model download progress, so the main AI chat's tools can report it.
let imageDownloadProgress: (ImageModelProgress & { active: boolean }) | null = null

/** IPC for the local image-generation runtime and model manager on Settings › 图片模型. */
export function registerLocalImageIpc(): void {
  ipcMain.handle('local-image:status', () => imageRuntimeStatus())
  ipcMain.handle('local-image:probe', () => probeImageRuntime(true))
  ipcMain.handle('local-image:start', (_event, modelId: unknown) =>
    startImageRuntime(typeof modelId === 'string' && modelId ? modelId : undefined),
  )
  ipcMain.handle('local-image:stop', () => {
    stopImageRuntime()
    return imageRuntimeStatus()
  })
  ipcMain.handle('local-image:fetch-runtime', async () => {
    try {
      await fetchImageRuntime((progress) =>
        broadcast('local-image:runtime-progress', progress satisfies RuntimeFetchProgress),
      )
    } catch (error) {
      broadcast('local-image:runtime-progress', {
        phase: 'error',
        received: 0,
        total: 0,
        error: error instanceof Error ? error.message : String(error),
      } satisfies RuntimeFetchProgress)
      throw error
    }
    return probeImageRuntime(true)
  })
  ipcMain.handle('local-image:models', () => listImageModels())
  ipcMain.handle('local-image:model-download', async (_event, modelId: unknown) => {
    const id = typeof modelId === 'string' ? modelId : ''
    const track = (progress: ImageModelProgress): void => {
      imageDownloadProgress = {
        ...progress,
        active: progress.phase === 'download' || progress.phase === 'verifying',
      }
      broadcast('local-image:model-progress', progress)
    }
    try {
      await downloadImageModel(id, track)
    } catch (error) {
      if (imageDownloadProgress && imageDownloadProgress.modelId === id) {
        imageDownloadProgress = {
          ...imageDownloadProgress,
          active: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
      throw error
    }
    return listImageModels()
  })
  ipcMain.handle('local-image:download-state', () => imageDownloadProgress)
  ipcMain.handle('local-image:model-cancel', (_event, modelId: unknown) => {
    cancelImageModelDownload(typeof modelId === 'string' ? modelId : '')
  })
  ipcMain.handle('local-image:model-import', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const picked = await dialog.showOpenDialog(win ?? (undefined as never), {
      properties: ['openFile'],
      filters: [{ name: 'GGUF', extensions: ['gguf'] }],
    })
    const path = picked.canceled ? '' : (picked.filePaths[0] ?? '')
    if (!path) return listImageModels()
    await registerImportedImageModel(path)
    return listImageModels()
  })
  /**
   * Generation is reserved for the image editor interface: the sender must be
   * an image tab's webContents, so other apps cannot drive the local model.
   */
  ipcMain.handle('local-image:generate', async (event, request: unknown) => {
    if (!isImageView(event.sender.id)) {
      throw new Error('本地图片模型仅可在图片界面中调用')
    }
    const payload = (request ?? {}) as Partial<ImageGenerateRequest>
    return generateLocalImage({
      prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
      ...(typeof payload.negativePrompt === 'string'
        ? { negativePrompt: payload.negativePrompt }
        : {}),
      width: Number(payload.width),
      height: Number(payload.height),
      ...(payload.steps !== undefined ? { steps: Number(payload.steps) } : {}),
      ...(payload.seed !== undefined ? { seed: Number(payload.seed) } : {}),
      ...(typeof payload.modelId === 'string' && payload.modelId
        ? { modelId: payload.modelId }
        : {}),
    })
  })
  ipcMain.handle('local-image:generate-cancel', (event) => {
    if (isImageView(event.sender.id)) cancelLocalImageGeneration()
  })
  ipcMain.handle('local-image:model-remove', (_event, modelId: unknown) => {
    const id = typeof modelId === 'string' ? modelId : ''
    // the running server maps the weights: removing them stops it first
    if (loadedImageModelId() === id) stopImageRuntime()
    removeImageModel(id)
    if (readImageActiveConfig().modelId === id) setImageDefaultModel('')
    return listImageModels()
  })
  ipcMain.handle('local-image:active-config', () => readImageActiveConfig())
  ipcMain.handle('local-image:set-default-model', (_event, modelId: unknown) => {
    const id = typeof modelId === 'string' ? modelId.trim() : ''
    if (id && !listImageModels().some((model) => model.id === id && model.installed)) {
      throw new Error('模型尚未下载或导入')
    }
    return setImageDefaultModel(id)
  })
  ipcMain.handle('local-image:set-auto-start', (_event, enabled: unknown) =>
    setImageAutoStart(enabled === true),
  )
  // honor the saved auto-start switch once Electron is ready
  void app.whenReady().then(() => autoStartImageModel())
}
