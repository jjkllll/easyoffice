import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import {
  autoStartImageModel,
  cancelLocalImageGeneration,
  generateLocalImage,
  imageRuntimeStatus,
  isLocalImageGenerating,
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
import { refreshServerAiModels } from '../server-ai-models'
import {
  cancelImageModelDownload,
  downloadImageModel,
  imageModelLlmFilePath,
  imageModelTextDecoderPair,
  listImageModels,
  registerImportedImageModel,
  removeImageModel,
  type ImageModelProgress,
} from './models'
import {
  cancelTextDecoderDownload,
  downloadTextDecoder,
  imageTextDecoderInstalled,
  imageTextDecoderModels,
  importImageTextDecoder,
  installTextDecoderFromFile,
  removeImageTextDecoder,
} from './text-decoders'
import { fetchImageRuntime, type RuntimeFetchProgress } from './runtime-fetch'
import {
  apiImageModelOptions,
  cancelApiImageGeneration,
  generateApiImage,
  type ApiImageGenerateRequest,
} from './api-image'

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

// Latest image-model download progress, so the main AI chat's tools can report it.
let imageDownloadProgress: (ImageModelProgress & { active: boolean }) | null = null

function parseImageGeneratePayload(request: unknown): ImageGenerateRequest {
  const payload = (request ?? {}) as Partial<ImageGenerateRequest>
  return {
    prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
    ...(typeof payload.negativePrompt === 'string'
      ? { negativePrompt: payload.negativePrompt }
      : {}),
    width: Number(payload.width),
    height: Number(payload.height),
    ...(payload.steps !== undefined ? { steps: Number(payload.steps) } : {}),
    ...(payload.seed !== undefined ? { seed: Number(payload.seed) } : {}),
    ...(typeof payload.modelId === 'string' && payload.modelId ? { modelId: payload.modelId } : {}),
    ...(typeof payload.referenceImage === 'string' && payload.referenceImage
      ? { referenceImage: payload.referenceImage }
      : {}),
    ...(payload.referenceStrength !== undefined
      ? { referenceStrength: Number(payload.referenceStrength) }
      : {}),
    ...(typeof payload.textDecoderId === 'string' && payload.textDecoderId
      ? { textDecoderId: payload.textDecoderId }
      : {}),
  }
}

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
  ipcMain.handle('local-image:fetch-runtime', async (_event, variantRaw: unknown) => {
    const variant = variantRaw === 'cuda' ? 'cuda' : 'vulkan'
    try {
      await fetchImageRuntime(
        (progress) =>
          broadcast('local-image:runtime-progress', progress satisfies RuntimeFetchProgress),
        variant,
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
    // A newly installed CUDA runtime takes effect on the next start: a server
    // already running on the old backend would otherwise keep using Vulkan.
    if (variant === 'cuda' && !isLocalImageGenerating()) stopImageRuntime()
    return probeImageRuntime(true)
  })
  ipcMain.handle('local-image:models', () => listImageModels())
  ipcMain.handle('local-image:text-decoders', () => imageTextDecoderModels())
  ipcMain.handle('local-image:text-decoder-download', async (_event, modelId: unknown) => {
    const id = typeof modelId === 'string' ? modelId : ''
    await downloadTextDecoder(id, (progress) =>
      broadcast('local-image:text-decoder-progress', progress),
    )
    broadcast('local-image:changed', null)
    return imageTextDecoderModels()
  })
  ipcMain.handle('local-image:text-decoder-cancel', (_event, modelId: unknown) => {
    cancelTextDecoderDownload(typeof modelId === 'string' ? modelId : '')
  })
  ipcMain.handle('local-image:text-decoder-import', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const picked = await dialog.showOpenDialog(win ?? (undefined as never), {
      properties: ['openFile'],
      filters: [{ name: '文字解码器（GGUF / safetensors）', extensions: ['gguf', 'safetensors'] }],
    })
    const path = picked.canceled ? '' : (picked.filePaths[0] ?? '')
    if (!path) return imageTextDecoderModels()
    const models = await importImageTextDecoder(path)
    broadcast('local-image:changed', null)
    return models
  })
  ipcMain.handle('local-image:text-decoder-remove', (_event, modelId: unknown) => {
    removeImageTextDecoder(String(modelId ?? ''))
    broadcast('local-image:changed', null)
    return imageTextDecoderModels()
  })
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
    // Pair the model with its standalone text decoder: reuse the already
    // verified llm file inside the model folder when digests match, otherwise
    // download the decoder from its catalog routes.
    const pair = imageModelTextDecoderPair(id)
    if (pair && !imageTextDecoderInstalled(pair.id)) {
      try {
        const source = imageModelLlmFilePath(id)
        if (source ? installTextDecoderFromFile(pair.id, source) : false) {
          const decoder = imageTextDecoderModels().find((entry) => entry.id === pair.id)
          broadcast('local-image:text-decoder-progress', {
            modelId: pair.id,
            phase: 'done',
            received: decoder?.sizeBytes ?? 0,
            total: decoder?.sizeBytes ?? 0,
          })
        } else {
          await downloadTextDecoder(pair.id, (progress) =>
            broadcast('local-image:text-decoder-progress', progress),
          )
        }
        broadcast('local-image:changed', null)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error('模型已下载，但配套文字解码器安装失败：' + detail, { cause: error })
      }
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
    return generateLocalImage(parseImageGeneratePayload(request))
  })
  ipcMain.handle('local-image:generate-cancel', (event) => {
    if (isImageView(event.sender.id)) cancelLocalImageGeneration()
  })
  // Settings › image models › local image model: preview-only generation test.
  ipcMain.handle('local-image:test-generate', async (_event, request: unknown) =>
    generateLocalImage(parseImageGeneratePayload(request)),
  )
  ipcMain.handle('local-image:test-cancel', () => cancelLocalImageGeneration())
  ipcMain.handle('local-image:api-models', async () => {
    await refreshServerAiModels().catch(() => undefined)
    return apiImageModelOptions()
  })
  ipcMain.handle('local-image:api-generate', async (event, request: unknown) => {
    if (!isImageView(event.sender.id)) {
      throw new Error('API 图片模型仅可在图片界面中调用')
    }
    const payload = (request ?? {}) as Partial<ApiImageGenerateRequest>
    return generateApiImage({
      prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
      modelId: typeof payload.modelId === 'string' ? payload.modelId : '',
      ...(typeof payload.referenceImage === 'string' && payload.referenceImage
        ? { referenceImage: payload.referenceImage }
        : {}),
      ...(Array.isArray(payload.referenceImages)
        ? {
            referenceImages: payload.referenceImages.filter(
              (value): value is string => typeof value === 'string' && value.length > 0,
            ),
          }
        : {}),
      ...(typeof payload.aspectRatio === 'string' && payload.aspectRatio
        ? { aspectRatio: payload.aspectRatio }
        : {}),
      ...(payload.resolution !== undefined ? { resolution: Number(payload.resolution) } : {}),
    })
  })
  ipcMain.handle('local-image:api-generate-cancel', (event) => {
    if (isImageView(event.sender.id)) cancelApiImageGeneration()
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
