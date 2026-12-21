import { useEffect, useRef, useState } from 'react'
import type { LanImagePeer } from '../../preload'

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
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [width, setWidth] = useState(initialSize.width)
  const [height, setHeight] = useState(initialSize.height)
  const [steps, setSteps] = useState(20)
  const [models, setModels] = useState<Array<{ id: string; label: string; installed: boolean }>>([])
  const [lanModels, setLanModels] = useState<LanImagePeer[]>([])
  const [modelId, setModelId] = useState('')
  const [backend, setBackend] = useState<'vulkan' | 'cpu' | ''>('')
  const [available, setAvailable] = useState(true)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)
  busyRef.current = busy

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
    const off = window.imageApi.onLocalImageLanChanged?.((next) => setLanModels(next))
    return () => off?.()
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
  const hasSelection =
    installedModels.some((model) => model.id === modelId) ||
    (selectedIsLan && lanModels.some((model) => model.id === modelId))
  const canGenerate = validPrompt && !busy && hasSelection && (selectedIsLan || available)

  // keep the selection valid when the LAN discovery list changes
  useEffect(() => {
    const localIds = installedModels.map((model) => model.id)
    const lanIds = lanModels.map((model) => model.id)
    if (modelId && (localIds.includes(modelId) || lanIds.includes(modelId))) return
    const next = localIds[0] ?? lanIds[0] ?? ''
    if (next) setModelId(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, lanModels])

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

  const cancel = (): void => {
    if (busy) void window.imageApi.localImageCancelGenerate()
    else onClose()
  }

  useEffect(
    () => () => {
      if (busyRef.current) void window.imageApi.localImageCancelGenerate()
    },
    [],
  )

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本地生图"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>本地生图（AI 生图）</h2>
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
              {installedModels.length === 0 && lanModels.length === 0 ? '未安装模型' : '请选择模型'}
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
            : selectedIsLan
              ? '将使用局域网中其他机器共享的生图模型生成图片。'
              : !available
                ? '本地生图运行时不可用；可在 设置 → 图片模型 → API 开启局域网模型检测后选择局域网模型。'
                : '首次生成会自动启动本地生图运行时并加载所选模型。SD1.5 常用 512×512，SDXL / FLUX / Qwen 常用 1024×1024。'}
        </p>
        {notice && <p className="image-dialog-hint image-gen-error">{notice}</p>}
        {busy && (
          <p className="image-dialog-hint">
            正在生成… 已用时 {elapsed} 秒（本地模型生成期间请勿关闭窗口）
          </p>
        )}

        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={cancel}>
            {busy ? '取消生成' : '取消'}
          </button>
          <button
            type="button"
            className="image-dialog-btn primary"
            disabled={!canGenerate}
            onClick={() => void generate()}
          >
            {busy ? '生成中…' : '生成图片'}
          </button>
        </div>
      </div>
    </div>
  )
}
