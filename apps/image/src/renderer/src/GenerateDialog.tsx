import { useEffect, useRef, useState } from 'react'
import { imageDimensions } from '@easyoffice/ai-provider/browser'
import type { ApiImageModelOption, LanImagePeer } from '../../preload'
import type {
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoState,
} from '../../../../shell/src/shared/local-video-api'
import type { ImageTextDecoderState } from '../../../../shell/src/shared/image-text-decoder-api'

export interface GenerateSize {
  width: number
  height: number
}

const GENERATE_SIZE_KEY = 'image-generate-size'
const SIZE_MIN = 64
const SIZE_MAX = 2048

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return 512
  // diffusion models work on 64-pixel latent tiles
  const rounded = Math.round(value / 64) * 64
  return Math.min(SIZE_MAX, Math.max(SIZE_MIN, rounded))
}

export function normalizeGenerateSize(width: number, height: number): GenerateSize {
  return { width: clampSize(width), height: clampSize(height) }
}

export function readGenerateSize(): GenerateSize {
  try {
    const parsed = JSON.parse(
      localStorage.getItem(GENERATE_SIZE_KEY) ?? 'null',
    ) as Partial<GenerateSize> | null
    if (parsed && typeof parsed.width === 'number' && typeof parsed.height === 'number') {
      return normalizeGenerateSize(parsed.width, parsed.height)
    }
  } catch {
    // fall through to the default
  }
  return { width: 512, height: 512 }
}

export function saveGenerateSize(size: GenerateSize): void {
  localStorage.setItem(
    GENERATE_SIZE_KEY,
    JSON.stringify(normalizeGenerateSize(size.width, size.height)),
  )
}

const PRESETS: GenerateSize[] = [
  { width: 512, height: 512 },
  { width: 768, height: 768 },
  { width: 1024, height: 1024 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
]

const API_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'] as const
const MAX_API_REFERENCES = 8
const API_RESOLUTIONS = [
  { value: 1024, label: '1024（1K）' },
  { value: 1536, label: '1536（1.5K）' },
  { value: 2048, label: '2048（2K）' },
  { value: 4096, label: '4096（4K）' },
] as const

function ReferenceField({
  reference,
  busy,
  onPick,
  onRemove,
}: {
  reference: { name: string; dataUrl: string } | null
  busy: boolean
  onPick: () => void
  onRemove: () => void
}): React.JSX.Element {
  return (
    <div className="image-gen-field">
      <span>参考图（可选）</span>
      <div className="image-gen-ref">
        {reference ? (
          <>
            <img src={reference.dataUrl} alt="" className="image-gen-ref-thumb" />
            <div className="image-gen-ref-meta">
              <span className="image-gen-ref-name">{reference.name}</span>
              <button type="button" className="image-dialog-btn" disabled={busy} onClick={onRemove}>
                移除参考图
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="image-gen-ref-pick" disabled={busy} onClick={onPick}>
            选择参考图…
          </button>
        )}
      </div>
    </div>
  )
}

function SingleMediaField({
  label,
  reference,
  busy,
  onPick,
  onRemove,
}: {
  label: string
  reference: { name: string; dataUrl: string } | null
  busy: boolean
  onPick: () => void
  onRemove: () => void
}): React.JSX.Element {
  return (
    <div className="image-gen-field">
      <span>{label}</span>
      <div className="image-gen-ref">
        {reference ? (
          <>
            <img src={reference.dataUrl} alt="" className="image-gen-ref-thumb" />
            <div className="image-gen-ref-meta">
              <span className="image-gen-ref-name">{reference.name}</span>
              <button type="button" className="image-dialog-btn" disabled={busy} onClick={onRemove}>
                移除
              </button>
            </div>
          </>
        ) : (
          <button type="button" className="image-gen-ref-pick" disabled={busy} onClick={onPick}>
            选择图片…
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * Local image generation dialog (image editor only). The prompt, model and
 * output size are set here; generation runs through the local sd-server model
 * and opens the result in the canvas.
 */
export function GenerateDialog({
  onClose,
  onGenerated,
}: {
  onClose: () => void
  onGenerated: (image: { name: string; dataUrl: string; size: number }) => void
}): React.JSX.Element {
  const initialSize = readGenerateSize()
  const [tab, setTab] = useState<'local' | 'api' | 'video'>('local')
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [reference, setReference] = useState<{ name: string; dataUrl: string } | null>(null)
  const [referenceStrength, setReferenceStrength] = useState(0.6)
  const [apiPrompt, setApiPrompt] = useState('')
  const [apiReferences, setApiReferences] = useState<Array<{ name: string; dataUrl: string }>>([])
  const [apiAspectRatio, setApiAspectRatio] = useState<string>('1:1')
  const [apiResolution, setApiResolution] = useState(1024)
  const [apiModels, setApiModels] = useState<ApiImageModelOption[]>([])
  const [apiModelId, setApiModelId] = useState('')
  const [videoState, setVideoState] = useState<LocalVideoState | null>(null)
  const [videoPrompt, setVideoPrompt] = useState('')
  const [videoNegativePrompt, setVideoNegativePrompt] = useState('')
  const [videoWidth, setVideoWidth] = useState(1344)
  const [videoHeight, setVideoHeight] = useState(768)
  const [videoFrames, setVideoFrames] = useState(56)
  const [videoFps, setVideoFps] = useState(24)
  const [videoSteps, setVideoSteps] = useState(20)
  const [videoSeed, setVideoSeed] = useState(-1)
  const [videoInitImage, setVideoInitImage] = useState<{ name: string; dataUrl: string } | null>(
    null,
  )
  const [videoEndImage, setVideoEndImage] = useState<{ name: string; dataUrl: string } | null>(null)
  const [videoRefImages, setVideoRefImages] = useState<Array<{ name: string; dataUrl: string }>>([])
  const [videoLoras, setVideoLoras] = useState<Record<string, number>>({})
  const [videoProgress, setVideoProgress] = useState<LocalVideoJobProgress | null>(null)
  const [videoResult, setVideoResult] = useState<LocalVideoGenerateResult | null>(null)
  const [videoSaveNotice, setVideoSaveNotice] = useState('')
  const [textDecoders, setTextDecoders] = useState<ImageTextDecoderState[]>([])
  const [textDecoderId, setTextDecoderId] = useState('')
  const [width, setWidth] = useState(initialSize.width)
  const [height, setHeight] = useState(initialSize.height)
  const [steps, setSteps] = useState(20)
  const [models, setModels] = useState<
    Array<{ id: string; label: string; installed: boolean; hasTextDecoder?: boolean }>
  >([])
  const [lanModels, setLanModels] = useState<LanImagePeer[]>([])
  const [modelId, setModelId] = useState('')
  const [backend, setBackend] = useState<'vulkan' | 'cpu' | ''>('')
  const [available, setAvailable] = useState(true)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)
  busyRef.current = busy
  const tabRef = useRef(tab)
  tabRef.current = tab

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.imageApi.localImageModels(),
      window.imageApi.localImageRuntimeStatus(),
      window.imageApi.localImageActiveConfig(),
      window.imageApi.localImageLanModels(),
    ])
      .then(([nextModels, status, config, nextLan]) => {
        if (!alive) return
        setModels(nextModels)
        setLanModels(nextLan)
        setAvailable(status.available)
        setBackend(status.backend)
        // CPU-only machines are slow: start with fewer steps unless the user changes it
        if (status.backend === 'cpu') setSteps((current) => (current === 20 ? 8 : current))
        const installed = nextModels.filter((model) => model.installed)
        const configured = installed.find((model) => model.id === config.modelId)
        const loaded = installed.find((model) => model.id === status.modelId)
        setModelId((current) => {
          if (
            current &&
            (installed.some((model) => model.id === current) ||
              nextLan.some((model) => model.id === current))
          ) {
            return current
          }
          return configured?.id ?? loaded?.id ?? installed[0]?.id ?? nextLan[0]?.id ?? ''
        })
      })
      .catch((error) => {
        if (alive) setNotice(error instanceof Error ? error.message : String(error))
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (tab !== 'local') return
    let alive = true
    const loadDecoders = (): void => {
      void window.imageApi
        .localImageTextDecoders()
        .then((list) => {
          if (alive) setTextDecoders(list)
        })
        .catch(() => undefined)
    }
    loadDecoders()
    const off = window.imageApi.onLocalImageChanged?.(() => {
      loadDecoders()
      void window.imageApi
        .localImageModels()
        .then((list) => {
          if (alive) setModels(list)
        })
        .catch(() => undefined)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [tab, modelId])

  useEffect(() => {
    let alive = true
    const loadVideoState = async (): Promise<void> => {
      try {
        const next = await window.imageApi.localVideoState()
        if (!alive) return
        setVideoState(next)
        setVideoLoras((current) => {
          const valid = new Set(next.loras.map((lora) => lora.id))
          const kept: Record<string, number> = {}
          for (const [id, value] of Object.entries(current)) {
            if (valid.has(id)) kept[id] = value
          }
          return kept
        })
      } catch {
        // video model config is optional for the local image tab
      }
    }
    void loadVideoState()
    const offChanged = window.imageApi.onLocalVideoChanged?.(() => {
      void loadVideoState()
    })
    const offProgress = window.imageApi.onLocalVideoProgress?.((event) => {
      setVideoProgress(event)
    })
    return () => {
      alive = false
      offChanged?.()
      offProgress?.()
    }
  }, [])

  useEffect(() => {
    const off = window.imageApi.onLocalImageLanChanged?.((next) => setLanModels(next))
    return () => off?.()
  }, [])

  useEffect(() => {
    let alive = true
    const loadModels = async (): Promise<void> => {
      try {
        const list = await window.imageApi.apiImageModels()
        if (!alive) return
        setApiModels(list)
        setApiModelId((current) =>
          current && list.some((model) => model.id === current) ? current : (list[0]?.id ?? ''),
        )
      } catch (error) {
        if (alive) setNotice(error instanceof Error ? error.message : String(error))
      }
    }
    void loadModels()
    const off = window.imageApi.onAiSettingsChanged?.(() => {
      void loadModels()
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  useEffect(() => {
    if (!busy) return
    const started = Date.now()
    setElapsed(0)
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  const installedModels = models.filter((model) => model.installed)
  const validPrompt = prompt.trim().length > 0
  const selectedIsLan = modelId.startsWith('lan:')
  const selectedLocalModel = installedModels.find((model) => model.id === modelId)
  const selectedHasTextDecoder = selectedLocalModel?.hasTextDecoder === true
  useEffect(() => {
    if (!selectedHasTextDecoder && textDecoderId) setTextDecoderId('')
    else if (
      textDecoderId &&
      !textDecoders.some((decoder) => decoder.installed && decoder.id === textDecoderId)
    ) {
      setTextDecoderId('')
    }
  }, [selectedHasTextDecoder, textDecoders, textDecoderId])
  const hasSelection =
    installedModels.some((model) => model.id === modelId) ||
    (selectedIsLan && lanModels.some((model) => model.id === modelId))
  const canGenerate = validPrompt && !busy && hasSelection && (selectedIsLan || available)
  const canGenerateApi = apiPrompt.trim().length > 0 && !busy && apiModelId.length > 0
  const videoRecipe = videoState?.config.recipe ?? 'minimax-h3-fl2va'
  const videoReady = videoState?.ready === true
  const canGenerateVideo = videoPrompt.trim().length > 0 && !busy && videoReady
  const videoAudioEnabled =
    videoState?.slots.some((slot) => slot.id === 'audio_vae' && slot.selectedInstalled) === true
  const apiPreview = imageDimensions(apiResolution, apiAspectRatio)

  // keep the selection valid when the LAN discovery list changes
  useEffect(() => {
    const localIds = installedModels.map((model) => model.id)
    const lanIds = lanModels.map((model) => model.id)
    if (modelId && (localIds.includes(modelId) || lanIds.includes(modelId))) return
    const next = localIds[0] ?? lanIds[0] ?? ''
    if (next) setModelId(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, lanModels])

  const pickReferenceImage = async (): Promise<{ name: string; dataUrl: string } | null> => {
    try {
      const opened = await window.imageApi.openDialog()
      if (!opened) return null
      if (!opened.dataUrl.startsWith('data:image/')) {
        setNotice('参考图格式不支持')
        return null
      }
      if (opened.dataUrl.length > 32 * 1024 * 1024) {
        setNotice('参考图文件过大（上限约 24 MB）')
        return null
      }
      return { name: opened.name, dataUrl: opened.dataUrl }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
      return null
    }
  }

  const pickReference = async (): Promise<void> => {
    const picked = await pickReferenceImage()
    if (!picked) return
    setReference(picked)
    setNotice('')
  }

  const pickApiReference = async (): Promise<void> => {
    if (apiReferences.length >= MAX_API_REFERENCES) {
      setNotice(`参考图最多 ${MAX_API_REFERENCES} 张`)
      return
    }
    const picked = await pickReferenceImage()
    if (!picked) return
    setApiReferences((current) => [...current, picked])
    setNotice('')
  }

  const chooseSize = (size: GenerateSize): void => {
    setWidth(size.width)
    setHeight(size.height)
    saveGenerateSize(size)
  }

  const generate = async (): Promise<void> => {
    if (!canGenerate) return
    const size = normalizeGenerateSize(width, height)
    setWidth(size.width)
    setHeight(size.height)
    saveGenerateSize(size)
    setBusy(true)
    setNotice('')
    try {
      const result = await window.imageApi.localImageGenerate({
        prompt: prompt.trim(),
        ...(negativePrompt.trim() ? { negativePrompt: negativePrompt.trim() } : {}),
        width: size.width,
        height: size.height,
        steps,
        ...(modelId ? { modelId } : {}),
        ...(reference ? { referenceImage: reference.dataUrl, referenceStrength } : {}),
        ...(textDecoderId ? { textDecoderId } : {}),
      })
      const base64 = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1)
      const bytes = Math.floor((base64.length * 3) / 4)
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      onGenerated({ name: `AI生图-${stamp}.png`, dataUrl: result.dataUrl, size: bytes })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const generateApi = async (): Promise<void> => {
    if (!canGenerateApi) return
    setBusy(true)
    setNotice('')
    try {
      const result = await window.imageApi.apiImageGenerate({
        prompt: apiPrompt.trim(),
        modelId: apiModelId,
        aspectRatio: apiAspectRatio,
        resolution: apiResolution,
        ...(apiReferences.length
          ? { referenceImages: apiReferences.map((reference) => reference.dataUrl) }
          : {}),
      })
      const base64 = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1)
      const bytes = Math.floor((base64.length * 3) / 4)
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const mime = /^data:image\/([a-z0-9.+-]+)/i.exec(result.dataUrl)?.[1] ?? 'png'
      const ext =
        mime === 'jpeg'
          ? 'jpg'
          : mime === 'webp'
            ? 'webp'
            : mime === 'gif'
              ? 'gif'
              : mime === 'svg+xml'
                ? 'svg'
                : 'png'
      onGenerated({ name: `AI生图-${stamp}.${ext}`, dataUrl: result.dataUrl, size: bytes })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const generateVideo = async (): Promise<void> => {
    if (!canGenerateVideo) return
    setBusy(true)
    setNotice('')
    setVideoResult(null)
    setVideoSaveNotice('')
    setVideoProgress({ phase: 'running', stage: 'queued' })
    try {
      const result = await window.imageApi.localVideoGenerate({
        prompt: videoPrompt.trim(),
        ...(videoNegativePrompt.trim() ? { negativePrompt: videoNegativePrompt.trim() } : {}),
        width: videoWidth,
        height: videoHeight,
        videoFrames,
        fps: videoFps,
        steps: videoSteps,
        seed: videoSeed,
        ...(videoRecipe === 'minimax-h3-ref2va'
          ? videoRefImages.length
            ? { refImages: videoRefImages.map((image) => image.dataUrl) }
            : {}
          : {
              ...(videoInitImage ? { initImage: videoInitImage.dataUrl } : {}),
              ...(videoEndImage ? { endImage: videoEndImage.dataUrl } : {}),
            }),
        ...(Object.keys(videoLoras).length
          ? {
              loras: Object.entries(videoLoras).map(([id, multiplier]) => ({
                id,
                multiplier,
              })),
            }
          : {}),
      })
      setVideoResult(result)
      setNotice('')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const saveVideo = async (): Promise<void> => {
    if (!videoResult) return
    try {
      const base64 = videoResult.dataUrl.slice(videoResult.dataUrl.indexOf(',') + 1)
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      const ext =
        videoResult.outputFormat === 'webp'
          ? 'webp'
          : videoResult.outputFormat === 'avi'
            ? 'avi'
            : videoResult.outputFormat === 'mp4'
              ? 'mp4'
              : 'webm'
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const saved = await window.imageApi.save({
        data: bytes,
        format: ext,
        name: `AI视频-${stamp}.${ext}`,
      })
      setVideoSaveNotice(saved ? `已保存：${saved.path}` : '已取消保存')
    } catch (error) {
      setVideoSaveNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const pickVideoImage = async (apply: (image: { name: string; dataUrl: string }) => void) => {
    const picked = await pickReferenceImage()
    if (!picked) return
    apply(picked)
    setNotice('')
  }

  const cancel = (): void => {
    if (busy) {
      if (tab === 'local') void window.imageApi.localImageCancelGenerate()
      else if (tab === 'api') void window.imageApi.apiImageCancelGenerate()
      else void window.imageApi.localVideoCancelGenerate()
    } else onClose()
  }

  useEffect(
    () => () => {
      if (!busyRef.current) return
      if (tabRef.current === 'local') void window.imageApi.localImageCancelGenerate()
      else if (tabRef.current === 'api') void window.imageApi.apiImageCancelGenerate()
      else void window.imageApi.localVideoCancelGenerate()
    },
    [],
  )

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="生图"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="image-gen-tabs" role="tablist" aria-label="生图方式">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'local'}
            className={`image-gen-tab${tab === 'local' ? ' on' : ''}`}
            disabled={busy}
            onClick={() => {
              setTab('local')
              setNotice('')
            }}
          >
            本地生图（AI 生图）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'api'}
            className={`image-gen-tab${tab === 'api' ? ' on' : ''}`}
            disabled={busy}
            onClick={() => {
              setTab('api')
              setNotice('')
            }}
          >
            api生图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'video'}
            className={`image-gen-tab${tab === 'video' ? ' on' : ''}`}
            disabled={busy}
            onClick={() => {
              setTab('video')
              setNotice('')
            }}
          >
            本地视频
          </button>
        </div>
        <div className="image-gen-body">
          {tab === 'local' ? (
            <>
              <div className="image-gen-field">
                <span>提示词</span>
                <textarea
                  value={prompt}
                  placeholder="例如：一只坐在窗台上的橘猫，柔和日光，摄影风格"
                  rows={3}
                  autoFocus
                  disabled={busy}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </div>
              <div className="image-gen-field">
                <span>负面提示词（可选）</span>
                <input
                  type="text"
                  value={negativePrompt}
                  placeholder="不想出现的内容，如：模糊、文字、低质量"
                  disabled={busy}
                  onChange={(event) => setNegativePrompt(event.target.value)}
                />
              </div>
              <ReferenceField
                reference={reference}
                busy={busy}
                onPick={() => void pickReference()}
                onRemove={() => setReference(null)}
              />
              {reference && (
                <div className="image-dialog-row">
                  <span>参考强度</span>
                  <input
                    type="range"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={referenceStrength}
                    disabled={busy}
                    aria-label="参考强度"
                    onChange={(event) => setReferenceStrength(Number(event.target.value))}
                  />
                  <em>{Math.round(referenceStrength * 100)}%（越低越接近参考图）</em>
                </div>
              )}

              <div className="image-dialog-row">
                <span>大小</span>
                <input
                  type="number"
                  min={SIZE_MIN}
                  max={SIZE_MAX}
                  step={64}
                  value={width}
                  disabled={busy}
                  aria-label="宽度"
                  style={{ width: 84 }}
                  onChange={(event) => setWidth(Number(event.target.value))}
                />
                <em>×</em>
                <input
                  type="number"
                  min={SIZE_MIN}
                  max={SIZE_MAX}
                  step={64}
                  value={height}
                  disabled={busy}
                  aria-label="高度"
                  style={{ width: 84 }}
                  onChange={(event) => setHeight(Number(event.target.value))}
                />
                <em>px</em>
              </div>
              <div className="image-dialog-row image-gen-presets">
                <span>预设</span>
                {PRESETS.map((preset) => (
                  <button
                    key={`${preset.width}x${preset.height}`}
                    type="button"
                    className={`image-crop-ratio${width === preset.width && height === preset.height ? ' on' : ''}`}
                    disabled={busy}
                    onClick={() => chooseSize(preset)}
                  >
                    {preset.width} × {preset.height}
                  </button>
                ))}
              </div>

              <div className="image-dialog-row">
                <span>模型</span>
                <select
                  value={modelId}
                  disabled={busy || (installedModels.length === 0 && lanModels.length === 0)}
                  aria-label="本地生图模型"
                  onChange={(event) => setModelId(event.target.value)}
                >
                  <option value="">
                    {installedModels.length === 0 && lanModels.length === 0
                      ? '未安装模型'
                      : '请选择模型'}
                  </option>
                  {installedModels.length > 0 && (
                    <optgroup label="本地模型">
                      {installedModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {lanModels.length > 0 && (
                    <optgroup label="局域网模型">
                      {lanModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          局域网 · {model.host} · {model.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              {selectedHasTextDecoder && (
                <div className="image-dialog-row">
                  <span>文字解码器</span>
                  <select
                    value={textDecoderId}
                    disabled={busy}
                    aria-label="本地文字解码器"
                    onChange={(event) => setTextDecoderId(event.target.value)}
                  >
                    <option value="">模型自带文字解码器</option>
                    {textDecoders
                      .filter((decoder) => decoder.installed)
                      .map((decoder) => (
                        <option key={decoder.id} value={decoder.id}>
                          {decoder.label}
                          {decoder.imported ? '（本地导入）' : ''}
                        </option>
                      ))}
                  </select>
                  {!textDecoders.some((decoder) => decoder.installed) && (
                    <em>可在 设置 → 图片模型 → 本地图片模型 → 文字解码器 导入</em>
                  )}
                </div>
              )}
              <div className="image-dialog-row">
                <span>步数</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  step={1}
                  value={steps}
                  disabled={busy}
                  aria-label="生成步数"
                  style={{ width: 84 }}
                  onChange={(event) =>
                    setSteps(Math.min(60, Math.max(1, Math.round(Number(event.target.value) || 1))))
                  }
                />
                <em>
                  steps
                  {!selectedIsLan && backend === 'cpu' ? ' · CPU 模式，生成较慢，请耐心等待' : ''}
                </em>
              </div>

              <p className="image-dialog-hint">
                {installedModels.length === 0 && lanModels.length === 0
                  ? !available
                    ? '本地生图运行时不可用（未随包提供或无法启动）。可在 设置 → 图片模型 → API 开启局域网模型检测后使用其他机器的生图模型。'
                    : '尚未安装本地生图模型：请先到 设置 → 图片模型 → 本地图片模型 下载或导入；或在 API 页勾选「自动检测局域网中可用模型」。'
                  : reference
                    ? '将用参考图进行图生图生成（输出大小为上方设置的大小，强度越低越接近参考图）。'
                    : selectedIsLan
                      ? '将使用局域网中其他机器共享的生图模型生成图片。'
                      : !available
                        ? '本地生图运行时不可用；可在 设置 → 图片模型 → API 开启局域网模型检测后选择局域网模型。'
                        : '首次生成会自动启动本地生图运行时并加载所选模型。SD1.5 常用 512×512，SDXL / FLUX / Qwen 常用 1024×1024。'}
              </p>
            </>
          ) : tab === 'api' ? (
            <>
              <div className="image-gen-field">
                <span>提示词</span>
                <textarea
                  value={apiPrompt}
                  placeholder="例如：一只坐在窗台上的橘猫，柔和日光，摄影风格"
                  rows={3}
                  disabled={busy}
                  onChange={(event) => setApiPrompt(event.target.value)}
                />
              </div>
              <div className="image-gen-field">
                <span>参考图（可选，最多 {MAX_API_REFERENCES} 张）</span>
                <div className="image-gen-ref-list">
                  {apiReferences.map((reference, index) => (
                    <div key={`${index}-${reference.name}`} className="image-gen-ref-item">
                      <img src={reference.dataUrl} alt="" className="image-gen-ref-thumb" />
                      <span className="image-gen-ref-name">{reference.name}</span>
                      <button
                        type="button"
                        className="image-dialog-btn"
                        disabled={busy}
                        onClick={() =>
                          setApiReferences((current) => current.filter((_, i) => i !== index))
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}
                  {apiReferences.length < MAX_API_REFERENCES && (
                    <button
                      type="button"
                      className="image-gen-ref-pick"
                      disabled={busy}
                      onClick={() => void pickApiReference()}
                    >
                      {apiReferences.length === 0 ? '选择参考图…' : '添加参考图…'}
                    </button>
                  )}
                </div>
              </div>
              <div className="image-dialog-row">
                <span>分辨率</span>
                <select
                  value={apiResolution}
                  disabled={busy}
                  aria-label="API 生图分辨率"
                  onChange={(event) => setApiResolution(Number(event.target.value))}
                >
                  {API_RESOLUTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <em>长边像素</em>
              </div>
              <div className="image-dialog-row">
                <span>比例</span>
                <select
                  value={apiAspectRatio}
                  disabled={busy}
                  aria-label="API 生图比例"
                  onChange={(event) => setApiAspectRatio(event.target.value)}
                >
                  {API_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
                <em>
                  预计 {apiPreview.width} × {apiPreview.height} px
                </em>
              </div>
              <div className="image-dialog-row">
                <span>模型</span>
                <select
                  value={apiModelId}
                  disabled={busy || apiModels.length === 0}
                  aria-label="API 生图模型"
                  onChange={(event) => setApiModelId(event.target.value)}
                >
                  <option value="">
                    {apiModels.length === 0 ? '未配置 API 模型' : '请选择模型'}
                  </option>
                  {apiModels.some((model) => model.source === 'byok') && (
                    <optgroup label="已配置 API 模型">
                      {apiModels
                        .filter((model) => model.source === 'byok')
                        .map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.label}
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {apiModels.some((model) => model.source === 'server') && (
                    <optgroup label="官方 API 模型">
                      {apiModels
                        .filter((model) => model.source === 'server')
                        .map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.label}
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <p className="image-dialog-hint">
                {apiModels.length === 0
                  ? '尚未配置可用的生图 API 模型：请到 设置 → 图片模型 → API 配置自己的模型，或登录 EasyOffice 账号后使用官方 API 模型。'
                  : apiReferences.length
                    ? '将把参考图提交给所选 API 模型进行编辑/图生图生成；官方 API 模型会先上传参考图到文件床并传入参考图链接。'
                    : `通过所选 API 模型生成图片，预计输出尺寸 ${apiPreview.width} × ${apiPreview.height} px。部分模型会按自身支持的固定尺寸绘制，比例会生效。`}
              </p>
            </>
          ) : (
            <>
              <div className="image-dialog-row">
                <span>视频模型</span>
                <em>
                  {videoState
                    ? `${videoRecipe === 'minimax-h3-ref2va' ? 'Ref2VA' : 'FL2VA'} · ${videoState.slots.find((slot) => slot.id === 'diffusion_model')?.selectedLabel ?? '未选择主模型'}`
                    : '读取中…'}
                </em>
                <button
                  type="button"
                  className="image-dialog-btn"
                  disabled={busy}
                  onClick={() => void window.imageApi.openVideoModelSettings?.()}
                >
                  管理视频模型
                </button>
              </div>
              {!videoReady && (
                <p className="image-dialog-hint image-gen-error">
                  {videoState
                    ? `视频模型组件未就绪：${videoState.missing.join('；')}。请到 设置 → 视频模型 中下载或导入组件。`
                    : '尚未读取到本地视频模型配置。'}
                </p>
              )}
              <div className="image-gen-field">
                <span>提示词</span>
                <textarea
                  value={videoPrompt}
                  placeholder="描述要生成的视频，例如：雨夜霓虹街道上行走的猫，电影镜头感"
                  rows={3}
                  disabled={busy}
                  onChange={(event) => setVideoPrompt(event.target.value)}
                />
              </div>
              <div className="image-gen-field">
                <span>负面提示词（可选）</span>
                <input
                  type="text"
                  value={videoNegativePrompt}
                  placeholder="不想出现的内容"
                  disabled={busy}
                  onChange={(event) => setVideoNegativePrompt(event.target.value)}
                />
              </div>
              {videoRecipe === 'minimax-h3-ref2va' ? (
                <div className="image-gen-field">
                  <span>参考图（可选，最多 8 张，Ref2VA）</span>
                  <div className="image-gen-ref-list">
                    {videoRefImages.map((image, index) => (
                      <div key={`${index}-${image.name}`} className="image-gen-ref-item">
                        <img src={image.dataUrl} alt="" className="image-gen-ref-thumb" />
                        <span className="image-gen-ref-name">{image.name}</span>
                        <button
                          type="button"
                          className="image-dialog-btn"
                          disabled={busy}
                          onClick={() =>
                            setVideoRefImages((current) => current.filter((_, i) => i !== index))
                          }
                        >
                          移除
                        </button>
                      </div>
                    ))}
                    {videoRefImages.length < 8 && (
                      <button
                        type="button"
                        className="image-gen-ref-pick"
                        disabled={busy}
                        onClick={() =>
                          void pickVideoImage((image) =>
                            setVideoRefImages((current) => [...current, image]),
                          )
                        }
                      >
                        {videoRefImages.length === 0 ? '选择参考图…' : '添加参考图…'}
                      </button>
                    )}
                  </div>
                  <span className="image-dialog-hint">
                    参考图在提示词中用 &lt;Picture 1&gt;、&lt;Picture 2&gt;
                    等引用；参考图模式不能同时使用首尾帧。
                  </span>
                </div>
              ) : (
                <>
                  <SingleMediaField
                    label="首帧图（可选）"
                    reference={videoInitImage}
                    busy={busy}
                    onPick={() => void pickVideoImage(setVideoInitImage)}
                    onRemove={() => setVideoInitImage(null)}
                  />
                  <SingleMediaField
                    label="尾帧图（可选）"
                    reference={videoEndImage}
                    busy={busy}
                    onPick={() => void pickVideoImage(setVideoEndImage)}
                    onRemove={() => setVideoEndImage(null)}
                  />
                </>
              )}
              <div className="image-dialog-row">
                <span>尺寸</span>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  step={32}
                  value={videoWidth}
                  disabled={busy}
                  aria-label="视频宽度"
                  style={{ width: 84 }}
                  onChange={(event) => setVideoWidth(Number(event.target.value))}
                />
                <em>×</em>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  step={32}
                  value={videoHeight}
                  disabled={busy}
                  aria-label="视频高度"
                  style={{ width: 84 }}
                  onChange={(event) => setVideoHeight(Number(event.target.value))}
                />
                <em>px（32 的倍数）</em>
              </div>
              <div className="image-dialog-row">
                <span>帧数</span>
                <input
                  type="number"
                  min={5}
                  max={4096}
                  step={1}
                  value={videoFrames}
                  disabled={busy}
                  aria-label="视频帧数"
                  style={{ width: 84 }}
                  onChange={(event) => setVideoFrames(Number(event.target.value))}
                />
                <em>frames（H3 为 17n+5 对齐）</em>
              </div>
              <div className="image-dialog-row">
                <span>FPS</span>
                <input
                  type="number"
                  min={1}
                  max={40}
                  step={1}
                  value={videoFps}
                  disabled={busy}
                  aria-label="视频帧率"
                  style={{ width: 84 }}
                  onChange={(event) => setVideoFps(Number(event.target.value))}
                />
                <em>帧/秒</em>
              </div>
              <div className="image-dialog-row">
                <span>步数</span>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step={1}
                  value={videoSteps}
                  disabled={busy}
                  aria-label="视频采样步数"
                  style={{ width: 84 }}
                  onChange={(event) => setVideoSteps(Number(event.target.value))}
                />
                <span>种子</span>
                <input
                  type="number"
                  value={videoSeed}
                  disabled={busy}
                  aria-label="视频随机种子"
                  style={{ width: 96 }}
                  onChange={(event) => setVideoSeed(Number(event.target.value))}
                />
                <em>-1 随机</em>
              </div>
              <p className="image-dialog-hint">
                {videoAudioEnabled
                  ? 'Audio VAE 已选择：生成带同步音频的视频。'
                  : '未选择 Audio VAE：将生成无声视频（可在 设置 → 视频模型 中安装）。'}
              </p>
              <div className="image-gen-field">
                <span>LoRA（可选）</span>
                {videoState?.loras.length ? (
                  videoState.loras.map((lora) => (
                    <div className="image-gen-lora-row" key={lora.id}>
                      <label className="image-gen-lora-check">
                        <input
                          type="checkbox"
                          checked={videoLoras[lora.id] !== undefined}
                          disabled={busy}
                          onChange={(event) =>
                            setVideoLoras((current) => {
                              const next = { ...current }
                              if (event.target.checked) next[lora.id] = 1
                              else delete next[lora.id]
                              return next
                            })
                          }
                        />
                        {lora.name}
                      </label>
                      {videoLoras[lora.id] !== undefined && (
                        <input
                          type="number"
                          step={0.1}
                          min={-10}
                          max={10}
                          value={videoLoras[lora.id]}
                          disabled={busy}
                          aria-label={`${lora.name} 强度`}
                          style={{ width: 72 }}
                          onChange={(event) =>
                            setVideoLoras((current) => ({
                              ...current,
                              [lora.id]: Number(event.target.value) || 0,
                            }))
                          }
                        />
                      )}
                    </div>
                  ))
                ) : (
                  <span className="image-dialog-hint">
                    尚未安装 LoRA，可在 设置 → 视频模型 中导入。
                  </span>
                )}
              </div>
              {videoProgress && busy && (
                <p className="image-dialog-hint">
                  {videoProgress.stage ? `阶段：${videoProgress.stage}` : '正在排队…'}
                  {videoProgress.completed !== null &&
                  videoProgress.completed !== undefined &&
                  videoProgress.total
                    ? `（${videoProgress.completed}/${videoProgress.total}）`
                    : ''}
                </p>
              )}
              {videoResult && (
                <div className="image-gen-field">
                  <span>生成结果</span>
                  <video className="image-gen-video-preview" controls src={videoResult.dataUrl} />
                  <p className="image-dialog-hint">
                    {videoResult.outputFormat} · {videoResult.frameCount} 帧 · {videoResult.fps} FPS
                  </p>
                  <div className="image-gen-ref-meta">
                    <button
                      type="button"
                      className="image-dialog-btn"
                      disabled={busy}
                      onClick={() => void saveVideo()}
                    >
                      保存视频…
                    </button>
                    {videoSaveNotice && (
                      <span className="image-dialog-hint">{videoSaveNotice}</span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        {notice && <p className="image-dialog-hint image-gen-error">{notice}</p>}
        {busy && (
          <p className="image-dialog-hint">
            {tab === 'local'
              ? `正在生成… 已用时 ${elapsed} 秒（本地模型生成期间请勿关闭窗口）`
              : tab === 'api'
                ? `正在生成… 已用时 ${elapsed} 秒`
                : `正在生成视频… 已用时 ${elapsed} 秒（H3 视频生成耗时较长，请勿关闭窗口）`}
          </p>
        )}

        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={cancel}>
            {busy ? '取消生成' : '取消'}
          </button>
          <button
            type="button"
            className="image-dialog-btn primary"
            disabled={
              tab === 'local' ? !canGenerate : tab === 'api' ? !canGenerateApi : !canGenerateVideo
            }
            onClick={() =>
              void (tab === 'local' ? generate() : tab === 'api' ? generateApi() : generateVideo())
            }
          >
            {busy ? '生成中…' : tab === 'video' ? '生成视频' : '生成图片'}
          </button>
        </div>
      </div>
    </div>
  )
}
