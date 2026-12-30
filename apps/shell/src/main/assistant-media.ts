import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { sharedPathGrants } from '@easyoffice/electron-utils'
import type {
  AssistantGenerateImageInput,
  AssistantGenerateMediaResult,
  AssistantGenerateVideoInput,
  AssistantMediaModels,
} from '../shared/assistant-media-api'
import { HOME_CHANNELS } from '../shared/home-api'
import { generateApiImage, apiImageModelOptions } from './local-image/api-image'
import { listImageModels } from './local-image/models'
import {
  cancelLocalImageGeneration,
  generateLocalImage,
  readImageActiveConfig,
} from './local-image/runtime'
import { cancelApiImageGeneration } from './local-image/api-image'
import { imageTextDecoderModels } from './local-image/text-decoders'
import { getLocalVideoState } from './local-video/service'
import { cancelLocalVideoGeneration, generateLocalVideo } from './local-video/runtime'

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
}

let registered = false

function assistantMediaDir(): string {
  return join(app.getPath('pictures'), 'EasyOffice')
}

function timestamp(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function imageDataUrlFromPath(pathInput: unknown): string {
  const path = typeof pathInput === 'string' ? pathInput.trim() : ''
  if (!path) throw new Error('参考图路径为空')
  if (!existsSync(path)) throw new Error(`找不到参考图：${path}`)
  const stat = statSync(path)
  if (!stat.isFile()) throw new Error('参考图不是文件')
  if (stat.size > 24 * 1024 * 1024) throw new Error('参考图超过 24 MB 上限')
  const mime = IMAGE_MIME_BY_EXT[extname(path).toLowerCase()]
  if (!mime) throw new Error('参考图只支持 png / jpg / jpeg / webp / gif / bmp')
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`
}

function saveGeneratedDataUrl(
  dataUrl: string,
  kind: 'image' | 'video',
  senderId: number,
): { path: string; mime: string } {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl)
  if (!match) throw new Error('生成的媒体数据格式无效')
  const mime = match[1]!.toLowerCase()
  const bytes = Buffer.from(match[2]!, 'base64')
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('jpeg')
      ? 'jpg'
      : mime.includes('webp')
        ? 'webp'
        : mime.includes('gif')
          ? 'gif'
          : mime.includes('mp4')
            ? 'mp4'
            : mime.includes('avi') || mime.includes('msvideo')
              ? 'avi'
              : 'webm'
  const dir = assistantMediaDir()
  mkdirSync(dir, { recursive: true })
  const base = `${kind === 'image' ? 'AI生图' : 'AI视频'}-${timestamp()}`
  let target = join(dir, `${base}.${ext}`)
  let suffix = 2
  while (existsSync(target)) target = join(dir, `${base}-${suffix++}.${ext}`)
  writeFileSync(target, bytes)
  sharedPathGrants().grant(senderId, [target])
  return { path: target, mime }
}

export async function assistantMediaModels(): Promise<AssistantMediaModels> {
  const video = await getLocalVideoState()
  return {
    imageLocalModels: listImageModels().map((model) => ({
      id: model.id,
      label: model.label,
      installed: model.installed,
      hasTextDecoder: model.hasTextDecoder,
    })),
    imageApiModels: apiImageModelOptions().map((model) => ({
      id: model.id,
      label: model.label,
      source: model.source,
      provider: model.provider,
      model: model.model,
    })),
    imageTextDecoders: imageTextDecoderModels()
      .filter((decoder) => decoder.installed)
      .map((decoder) => ({
        id: decoder.id,
        label: decoder.label,
        installed: decoder.installed,
        ...(decoder.imported ? { imported: true } : {}),
      })),
    video: {
      ready: video.ready,
      recipe: video.config.recipe,
      missing: video.missing,
      loras: video.loras.map((lora) => ({ id: lora.id, name: lora.name })),
    },
  }
}

export async function assistantGenerateImage(
  raw: AssistantGenerateImageInput,
  senderId: number,
): Promise<AssistantGenerateMediaResult> {
  try {
    const input = raw ?? ({} as AssistantGenerateImageInput)
    const prompt = String(input.prompt ?? '').trim()
    if (!prompt) return { ok: false, error: '提示词不能为空' }
    const localModels = listImageModels()
    const apiModels = apiImageModelOptions()
    const requested = typeof input.model === 'string' ? input.model.trim() : ''
    const source = input.source === 'local' || input.source === 'api' ? input.source : 'auto'
    const localMatch = requested
      ? (localModels.find((model) => model.id === requested) ??
        localModels.find((model) => model.label.toLowerCase() === requested.toLowerCase()))
      : undefined
    const apiMatch = requested
      ? (apiModels.find(
          (model) =>
            model.id === requested || model.label.toLowerCase() === requested.toLowerCase(),
        ) ?? apiModels.find((model) => model.model.toLowerCase() === requested.toLowerCase()))
      : undefined
    if (requested && !localMatch && !apiMatch) {
      return {
        ok: false,
        error: `找不到生图模型「${requested}」。可先调用 media_models 查看可用模型。`,
      }
    }
    if (source === 'local' && requested && !localMatch) {
      return { ok: false, error: `本地图片模型中没有「${requested}」` }
    }
    if (source === 'api' && requested && !apiMatch) {
      return { ok: false, error: `API 生图模型中没有「${requested}」` }
    }
    let useLocal: (typeof localModels)[number] | undefined
    let useApi: (typeof apiModels)[number] | undefined
    if (source === 'local') {
      const configured = readImageActiveConfig().modelId
      useLocal =
        localMatch && localMatch.installed
          ? localMatch
          : localMatch
            ? undefined
            : (localModels.find((model) => model.id === configured && model.installed) ??
              localModels.find((model) => model.installed) ??
              undefined)
      if (requested && localMatch && !localMatch.installed) {
        return { ok: false, error: `本地图片模型「${localMatch.label}」尚未安装完成` }
      }
      if (!useLocal)
        return {
          ok: false,
          error: '没有已安装的本地图片模型，请先到 设置 → 图片模型 → 本地图片模型 下载或导入模型',
        }
    } else if (source === 'api') {
      useApi = apiMatch ?? apiModels[0]
      if (!useApi)
        return {
          ok: false,
          error:
            '没有可用的 API 生图模型，请先在 设置 → 图片模型 → API 配置模型或登录 EasyOffice 账号',
        }
    } else if (requested) {
      if (localMatch && apiMatch) {
        if (!localMatch.installed) useApi = apiMatch
        else useLocal = localMatch
      } else if (localMatch) {
        if (!localMatch.installed)
          return { ok: false, error: `本地图片模型「${localMatch.label}」尚未安装完成` }
        useLocal = localMatch
      } else useApi = apiMatch
    } else {
      const configured = readImageActiveConfig().modelId
      useLocal =
        localModels.find((model) => model.id === configured && model.installed) ??
        localModels.find((model) => model.installed)
      if (!useLocal) useApi = apiModels[0]
      if (!useLocal && !useApi) {
        return { ok: false, error: '没有可用的生图模型：请先安装本地图片模型或配置 API 图片模型' }
      }
    }

    const referenceImage = input.referenceImagePath
      ? imageDataUrlFromPath(input.referenceImagePath)
      : undefined
    if (useLocal) {
      let decoderId: string | undefined
      if (input.textDecoder) {
        const decoders = imageTextDecoderModels()
        const decoder = decoders.find(
          (entry) =>
            entry.installed &&
            (entry.id === input.textDecoder ||
              entry.label.toLowerCase() === input.textDecoder!.toLowerCase()),
        )
        if (!decoder) return { ok: false, error: `找不到文字解码器「${input.textDecoder}」` }
        decoderId = decoder.id
      }
      const result = await generateLocalImage({
        prompt,
        ...(input.negativePrompt?.trim() ? { negativePrompt: input.negativePrompt.trim() } : {}),
        width: Number.isFinite(Number(input.width)) ? Number(input.width) : 768,
        height: Number.isFinite(Number(input.height)) ? Number(input.height) : 768,
        ...(input.steps !== undefined ? { steps: Number(input.steps) } : {}),
        ...(input.seed !== undefined ? { seed: Number(input.seed) } : {}),
        modelId: useLocal.id,
        ...(referenceImage ? { referenceImage } : {}),
        ...(decoderId ? { textDecoderId: decoderId } : {}),
      })
      const saved = saveGeneratedDataUrl(result.dataUrl, 'image', senderId)
      return {
        ok: true,
        path: saved.path,
        width: result.width,
        height: result.height,
        model: useLocal.id,
        mime: saved.mime,
        note: decoderId ? `使用文字解码器 ${decoderId}` : undefined,
      }
    }
    if (!useApi) return { ok: false, error: '未选择生图模型' }
    const result = await generateApiImage({
      prompt,
      modelId: useApi.id,
      aspectRatio: input.aspectRatio ?? '1:1',
      resolution: Number.isFinite(Number(input.resolution)) ? Number(input.resolution) : 1024,
      ...(referenceImage ? { referenceImages: [referenceImage] } : {}),
    })
    const saved = saveGeneratedDataUrl(result.dataUrl, 'image', senderId)
    return {
      ok: true,
      path: saved.path,
      model: useApi.id,
      mime: saved.mime,
      ...(input.negativePrompt?.trim() ? { note: 'API 生图不支持负面提示词，已忽略' } : {}),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function assistantGenerateVideo(
  raw: AssistantGenerateVideoInput,
  senderId: number,
): Promise<AssistantGenerateMediaResult> {
  try {
    const input = raw ?? ({} as AssistantGenerateVideoInput)
    const prompt = String(input.prompt ?? '').trim()
    if (!prompt) return { ok: false, error: '提示词不能为空' }
    const state = await getLocalVideoState()
    if (!state.ready) {
      return {
        ok: false,
        error: `本地视频模型组件未就绪：${state.missing.join('；')}。请先到 设置 → 视频模型 中下载或导入组件。`,
      }
    }
    const initImage = input.initImagePath ? imageDataUrlFromPath(input.initImagePath) : undefined
    const endImage = input.endImagePath ? imageDataUrlFromPath(input.endImagePath) : undefined
    const refImages = Array.isArray(input.referenceImagePaths)
      ? input.referenceImagePaths.filter(Boolean).map(imageDataUrlFromPath)
      : []
    if (state.config.recipe === 'minimax-h3-ref2va') {
      if (initImage || endImage) {
        return { ok: false, error: '当前视频 recipe 为 Ref2VA，参考图模式不能同时使用首帧/尾帧' }
      }
    } else if (refImages.length > 0) {
      return {
        ok: false,
        error:
          '当前视频 recipe 为 FL2VA，不支持参考图；请使用首帧/尾帧或在 设置 → 视频模型 切换到 Ref2VA',
      }
    }
    const loras = (Array.isArray(input.loras) ? input.loras : []).flatMap((item) => {
      const wanted =
        typeof item.name === 'string'
          ? item.name.trim()
          : typeof item.id === 'string'
            ? item.id.trim()
            : ''
      if (!wanted) return []
      const found = state.loras.find(
        (lora) =>
          lora.id === wanted ||
          lora.name.toLowerCase() === wanted.toLowerCase() ||
          lora.fileName?.toLowerCase() === wanted.toLowerCase(),
      )
      if (!found)
        throw new Error(
          `找不到 LoRA「${wanted}」。可用 LoRA：${state.loras.map((lora) => lora.name).join('、') || '无'}`,
        )
      const multiplier = Number.isFinite(Number(item.multiplier)) ? Number(item.multiplier) : 1
      return [{ id: found.id, multiplier }]
    })
    const result = await generateLocalVideo({
      prompt,
      ...(input.negativePrompt?.trim() ? { negativePrompt: input.negativePrompt.trim() } : {}),
      width: Number.isFinite(Number(input.width)) ? Number(input.width) : 1344,
      height: Number.isFinite(Number(input.height)) ? Number(input.height) : 768,
      videoFrames: Number.isFinite(Number(input.videoFrames)) ? Number(input.videoFrames) : 56,
      fps: Number.isFinite(Number(input.fps)) ? Number(input.fps) : 24,
      ...(input.steps !== undefined ? { steps: Number(input.steps) } : {}),
      ...(input.seed !== undefined ? { seed: Number(input.seed) } : {}),
      ...(initImage ? { initImage } : {}),
      ...(endImage ? { endImage } : {}),
      ...(refImages.length > 0 ? { refImages } : {}),
      ...(loras.length > 0 ? { loras } : {}),
      ...(input.outputFormat ? { outputFormat: input.outputFormat } : {}),
    })
    const saved = saveGeneratedDataUrl(result.dataUrl, 'video', senderId)
    return {
      ok: true,
      path: saved.path,
      model: state.config.recipe,
      mime: saved.mime,
      note: `${result.frameCount} 帧 · ${result.fps} FPS${state.slots.some((slot) => slot.id === 'audio_vae' && slot.selectedInstalled) ? ' · 含音频' : ''}`,
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerAssistantMediaIpc(): void {
  if (registered) return
  registered = true
  ipcMain.handle(HOME_CHANNELS.aiMediaModels, () => assistantMediaModels())
  ipcMain.handle(HOME_CHANNELS.aiGenerateImage, (event, raw: unknown) =>
    assistantGenerateImage(raw as AssistantGenerateImageInput, event.sender.id),
  )
  ipcMain.handle(HOME_CHANNELS.aiGenerateVideo, (event, raw: unknown) =>
    assistantGenerateVideo(raw as AssistantGenerateVideoInput, event.sender.id),
  )
  ipcMain.handle(HOME_CHANNELS.aiCancelMediaGeneration, () => {
    cancelLocalImageGeneration()
    cancelApiImageGeneration()
    cancelLocalVideoGeneration()
  })
}
