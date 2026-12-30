import {
  AI_MEDIA_PROVIDERS,
  computeImageSize,
  generateImageWithProvider,
  getMediaProviderMeta,
  imageResolutionTier,
  mediaConfigUsable,
  type AiMediaProviderConfig,
  type AiMediaProviderId,
  type ByokMediaProviderId,
  type GenerateImageInput,
} from '@easyoffice/ai-provider'
import { loadMediaReference } from '@easyoffice/ai-search'
import { readSettings } from '../local-models/endpoint'
import { getCachedServerAiModels } from '../server-ai-models'
import { currentServiceAuthToken } from '../service-heartbeat'
import { updateServiceBaseUrl } from '../update-policy'

export interface ApiImageModelOption {
  /** byok:<providerId> or server:<officialModelId> */
  id: string
  label: string
  source: 'byok' | 'server'
  provider: string
  model: string
}

export interface ApiImageGenerateRequest {
  prompt: string
  modelId: string
  referenceImage?: string
  referenceImages?: string[]
  aspectRatio?: string
  /** long-edge pixel resolution, e.g. 1024 */
  resolution?: number
}

export interface ApiImageGenerateResult {
  dataUrl: string
  modelId: string
}

const RATIO_RE = /^(\d+):(\d+)$/
/** Matches the backend file bed upload limit of 20 MB per image. */
const FILE_BED_MAX_BYTES = 20 * 1024 * 1024

/** Upload one reference data URL to the backend file bed and return its public URL. */
export async function uploadReferenceToFileBed(
  dataUrl: string,
  index = 0,
  signal?: AbortSignal,
): Promise<string> {
  const token = currentServiceAuthToken()
  const base = updateServiceBaseUrl()
  if (!token) throw new Error('请先登录 EasyOffice 账号后再上传参考图')
  if (!base) throw new Error('未配置服务地址，无法上传参考图到文件床')
  const match = /^data:image\/([a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl)
  if (!match) throw new Error('参考图格式不支持（需要 base64 图片数据）')
  const mime = `image/${match[1]!.toLowerCase()}`
  const buffer = Buffer.from(match[2]!.replace(/\s+/g, ''), 'base64')
  if (buffer.byteLength > FILE_BED_MAX_BYTES) {
    throw new Error(`参考图超过文件床上限（${Math.round(FILE_BED_MAX_BYTES / 1024 / 1024)} MB）`)
  }
  const ext =
    match[1]!.toLowerCase() === 'jpeg'
      ? 'jpg'
      : match[1]!.toLowerCase() === 'svg+xml'
        ? 'svg'
        : match[1]!.toLowerCase()
  const name = `api-ref-${Date.now()}-${index + 1}.${ext}`
  const body = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer
  let res: Response
  try {
    res = await fetch(`${base.replace(/\/+$/, '')}/api/file-bed/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mime,
        'X-File-Name': encodeURIComponent(name),
      },
      body,
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(60_000)])
        : AbortSignal.timeout(60_000),
    })
  } catch (error) {
    throw new Error(`参考图上传失败：${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    })
  }
  let payload: Record<string, unknown> = {}
  try {
    payload = (await res.json()) as Record<string, unknown>
  } catch {
    // fall through to status handling
  }
  if (!res.ok) {
    const error = payload.error as { message?: unknown } | undefined
    if (res.status === 401) throw new Error('登录状态已失效，请重新登录 EasyOffice 账号')
    throw new Error(
      typeof error?.message === 'string' && error.message
        ? `参考图上传失败：${error.message}`
        : `参考图上传失败（HTTP ${res.status}）`,
    )
  }
  const item = payload.item as { url?: unknown } | undefined
  const url = typeof item?.url === 'string' ? item.url.trim() : ''
  if (!/^https?:\/\//i.test(url)) throw new Error('文件床未返回有效的参考图链接')
  return url
}

function byokOption(
  provider: AiMediaProviderId,
  config: AiMediaProviderConfig | undefined,
): ApiImageModelOption | null {
  if (provider === 'easyoffice' || provider === 'server' || provider === 'deepseek') return null
  const meta = getMediaProviderMeta(provider)
  if (!meta?.imageProtocol || !config || !mediaConfigUsable(meta, config)) return null
  const model = config.imageModel || meta.defaultImageModel
  if (!model) return null
  return {
    id: `byok:${provider}`,
    label: `${meta.label} · ${model}`,
    source: 'byok',
    provider,
    model,
  }
}

function serverOptions(): ApiImageModelOption[] {
  const settings = readSettings()
  const config = settings.media?.providers?.server
  const meta = getMediaProviderMeta('server')
  if (!config || !meta || !mediaConfigUsable(meta, config)) return []
  const snapshot = getCachedServerAiModels()
  const models =
    snapshot.imageModels.length > 0
      ? snapshot.imageModels
      : config.imageModel
        ? [{ id: config.imageModel, displayName: config.imageModel }]
        : []
  const preferred = config.imageModel
  return [...models]
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
    .map((model) => ({
      id: `server:${model.id}`,
      label: model.displayName || model.id,
      source: 'server' as const,
      provider: 'server',
      model: model.id,
    }))
}

/** Image API models the image dialog can use: configured BYOK providers first, then official models. */
export function apiImageModelOptions(): ApiImageModelOption[] {
  const settings = readSettings()
  const media = settings.media
  if (!media) return []
  const active = media.imageProvider
  const byok: ApiImageModelOption[] = []
  const seen = new Set<string>()
  const append = (provider: AiMediaProviderId): void => {
    if (seen.has(provider)) return
    seen.add(provider)
    const option = byokOption(provider, media.providers?.[provider])
    if (option) byok.push(option)
  }
  if (active !== 'server') append(active)
  for (const meta of AI_MEDIA_PROVIDERS) append(meta.id)
  const official = serverOptions()
  return active === 'server' ? [...official, ...byok] : [...byok, ...official]
}

let activeGeneration: AbortController | null = null

export async function generateApiImage(
  request: ApiImageGenerateRequest,
): Promise<ApiImageGenerateResult> {
  const prompt = String(request.prompt ?? '').trim()
  if (!prompt) throw new Error('请输入提示词')
  const modelId = String(request.modelId ?? '').trim()
  if (!modelId) throw new Error('请选择生图 API 模型')
  const aspectRatio =
    typeof request.aspectRatio === 'string' && RATIO_RE.test(request.aspectRatio)
      ? request.aspectRatio
      : undefined
  const rawReferences: string[] = []
  if (Array.isArray(request.referenceImages)) rawReferences.push(...request.referenceImages)
  if (typeof request.referenceImage === 'string') rawReferences.push(request.referenceImage)
  const referencesInput = rawReferences
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean)
    .slice(0, 8)
  for (const reference of referencesInput) {
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(reference)) {
      throw new Error('参考图格式不支持（需要图片数据）')
    }
    if (reference.length > 32 * 1024 * 1024) {
      throw new Error('参考图文件过大（上限约 24 MB）')
    }
  }
  const settings = readSettings()
  const media = settings.media
  if (!media) throw new Error('尚未配置生图 API 模型')
  let provider: ByokMediaProviderId
  let config: AiMediaProviderConfig
  if (modelId.startsWith('byok:')) {
    const providerId = modelId.slice(5) as AiMediaProviderId
    const meta = getMediaProviderMeta(providerId)
    if (!meta || providerId === 'server' || providerId === 'easyoffice' || !meta.imageProtocol) {
      throw new Error('不支持该生图 API 模型')
    }
    const saved = media.providers?.[providerId]
    if (!saved || !mediaConfigUsable(meta, saved)) {
      throw new Error(
        `生图 API 模型「${meta.label}」尚未配置完整（请检查 API Key / Base URL / 模型名）`,
      )
    }
    const model = saved.imageModel || meta.defaultImageModel
    if (!model) throw new Error(`生图 API 模型「${meta.label}」尚未填写模型名`)
    provider = providerId as ByokMediaProviderId
    config = { ...saved, imageModel: model }
  } else if (modelId.startsWith('server:')) {
    const meta = getMediaProviderMeta('server')
    const saved = media.providers?.server
    if (!meta || !saved || !mediaConfigUsable(meta, saved)) {
      throw new Error('请先登录 EasyOffice 账号后再使用官方 API 模型')
    }
    const model = modelId.slice(7) || saved.imageModel
    if (!model) throw new Error('官方生图 API 模型缺少模型标识')
    provider = 'server'
    config = { ...saved, imageModel: model }
  } else {
    throw new Error('未知的生图 API 模型')
  }
  const controller = new AbortController()
  activeGeneration = controller
  try {
    let references: GenerateImageInput['references']
    let referenceUrls: GenerateImageInput['referenceUrls']
    if (referencesInput.length) {
      if (provider === 'server') {
        // The preset server model consumes public file-bed URLs through {{REF_URL_n}}.
        referenceUrls = []
        for (const [index, ref] of referencesInput.entries()) {
          referenceUrls.push(await uploadReferenceToFileBed(ref, index, controller.signal))
        }
      } else {
        try {
          references = await Promise.all(referencesInput.map((ref) => loadMediaReference(ref)))
        } catch (error) {
          throw new Error(
            `参考图无法读取：${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          )
        }
      }
    }
    const input: GenerateImageInput = {
      prompt,
      ...(aspectRatio ? { aspectRatio } : {}),
      size: computeImageSize(request.resolution, aspectRatio),
      imageSize: imageResolutionTier(request.resolution),
      ...(references ? { references } : {}),
      ...(referenceUrls ? { referenceUrls } : {}),
    }
    const blob = await generateImageWithProvider(provider, config, input, controller.signal)
    const mime = blob.mime || 'image/png'
    return {
      dataUrl: `data:${mime};base64,${Buffer.from(blob.bytes).toString('base64')}`,
      modelId,
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('已取消生成', { cause: error })
    throw error
  } finally {
    if (activeGeneration === controller) activeGeneration = null
  }
}

export function cancelApiImageGeneration(): void {
  activeGeneration?.abort()
}
