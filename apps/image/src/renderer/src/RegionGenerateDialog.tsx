import { useEffect, useRef, useState } from 'react'
import { DEFAULT_MODEL_ID, type ModelId } from '../../shared/ai-model'
import type { Rect } from './document'
import { applyMask, segmentOnCpu } from './ai-cutout'

export interface RegionGeneratedImage {
  dataUrl: string
  prompt: string
  modelId: string
  width: number
  height: number
  matted: boolean
}

interface RawImage {
  dataUrl: string
  width: number
  height: number
  modelId: string
}

const DEFAULT_NEGATIVE_PROMPT = '低质量，模糊，变形，多余肢体，重复主体，文字，水印，杂乱背景'

function canvasFromDataUrl(dataUrl: string): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('无法创建图片画布'))
        return
      }
      ctx.drawImage(image, 0, 0)
      resolve(canvas)
    }
    image.onerror = () => reject(new Error('生成图片无法解码'))
    image.src = dataUrl
  })
}

/**
 * 拉框生图: the small dialog that turns a marquee on the canvas into one
 * standalone object layer. It runs the local image model at the marquee size,
 * optionally removes the background locally (keeping soft alpha), and hands the
 * finished picture to the editor to place in a new layer.
 */
export function RegionGenerateDialog({
  rect,
  mattingReady,
  mattingModelId = DEFAULT_MODEL_ID,
  onClose,
  onGenerated,
}: {
  rect: Rect
  mattingReady: boolean
  mattingModelId?: ModelId
  onClose: () => void
  onGenerated: (image: RegionGeneratedImage) => Promise<{ ok: boolean; error?: string }>
}): React.JSX.Element {
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState(DEFAULT_NEGATIVE_PROMPT)
  const [matteAvailable, setMatteAvailable] = useState(mattingReady)
  const [matting, setMatting] = useState(mattingReady)
  const [models, setModels] = useState<Array<{ id: string; label: string }>>([])
  const [modelId, setModelId] = useState('')
  const [loadingModels, setLoadingModels] = useState(true)
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState<'idle' | 'generating' | 'matting'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const [notice, setNotice] = useState('')
  const [matteError, setMatteError] = useState('')
  const [unmatted, setUnmatted] = useState<RawImage | null>(null)
  const [downloading, setDownloading] = useState(false)
  const busyRef = useRef(false)
  busyRef.current = busy
  const stageRef = useRef<'idle' | 'generating' | 'matting'>('idle')

  const updateStage = (next: 'idle' | 'generating' | 'matting'): void => {
    stageRef.current = next
    setStage(next)
  }
  const beginBusy = (): void => {
    busyRef.current = true
    setBusy(true)
  }
  const endBusy = (): void => {
    busyRef.current = false
    setBusy(false)
  }

  useEffect(() => {
    let alive = true
    void Promise.all([window.imageApi.localImageModels(), window.imageApi.localImageActiveConfig()])
      .then(([list, config]) => {
        if (!alive) return
        const installed = list
          .filter((model) => model.installed)
          .map((model) => ({ id: model.id, label: model.label }))
        setModels(installed)
        const preferred = installed.find((model) => model.id === config.modelId) ?? installed[0]
        setModelId((current) =>
          installed.some((model) => model.id === current) ? current : (preferred?.id ?? ''),
        )
      })
      .catch((error) => {
        if (alive) setNotice(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (alive) setLoadingModels(false)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (mattingReady) setMatteAvailable(true)
  }, [mattingReady])

  useEffect(() => {
    if (!busy) {
      setElapsed(0)
      return
    }
    const started = Date.now()
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  useEffect(
    () => () => {
      if (stageRef.current === 'generating') {
        void window.imageApi.localImageCancelGenerate()
      } else if (stageRef.current === 'matting') {
        void window.imageApi.aiCutoutCancel().catch(() => undefined)
      }
    },
    [],
  )

  const cancel = (): void => {
    if (stageRef.current === 'matting') {
      void window.imageApi.aiCutoutCancel().catch(() => undefined)
    } else if (stageRef.current === 'generating') {
      void window.imageApi.localImageCancelGenerate()
    }
    if (busyRef.current) {
      setNotice('正在取消…')
      return
    }
    onClose()
  }
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      cancelRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const downloadMatting = async (): Promise<void> => {
    if (downloading) return
    setDownloading(true)
    setNotice('')
    try {
      const result = await window.imageApi.aiModelDownload(mattingModelId)
      if (!result.ok) throw new Error(result.error ?? '抠图模型下载失败')
      setMatteAvailable(true)
      setMatting(true)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setDownloading(false)
    }
  }

  const runMatting = async (raw: RawImage): Promise<{ dataUrl: string } | null> => {
    updateStage('matting')
    setMatteError('')
    try {
      const canvas = await canvasFromDataUrl(raw.dataUrl)
      const mask = await segmentOnCpu(canvas, mattingModelId)
      let sum = 0
      for (let i = 0; i < mask.data.length; i += 1) sum += mask.data[i] ?? 0
      const coverage = mask.data.length > 0 ? sum / (mask.data.length * 255) : 0
      if (coverage > 0.98) throw new Error('抠图模型没有分离出前景（整张图都被保留）')
      if (coverage < 0.02) throw new Error('抠图模型没有在生成图中找到主体')
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('无法处理生成图片')
      applyMask(ctx, mask, canvas.width, canvas.height)
      return { dataUrl: canvas.toDataURL('image/png') }
    } catch (error) {
      setMatteError(error instanceof Error ? error.message : String(error))
      return null
    } finally {
      updateStage('idle')
    }
  }

  const commit = async (image: RawImage, matted: boolean): Promise<void> => {
    const applied = await onGenerated({
      dataUrl: image.dataUrl,
      prompt: prompt.trim(),
      modelId: image.modelId || modelId,
      width: image.width,
      height: image.height,
      matted,
    })
    if (!applied.ok) setNotice(applied.error ?? '无法放置生成的物品')
  }

  const validPrompt = prompt.trim().length > 0
  const hasModel = modelId.length > 0 && models.some((model) => model.id === modelId)
  const canGenerate =
    validPrompt &&
    hasModel &&
    !busy &&
    !downloading &&
    !loadingModels &&
    (!matting || matteAvailable)

  const generate = async (): Promise<void> => {
    if (!canGenerate) return
    beginBusy()
    setNotice('')
    setMatteError('')
    setUnmatted(null)
    updateStage('generating')
    try {
      const result = await window.imageApi.localImageGenerate({
        prompt: prompt.trim(),
        ...(negativePrompt.trim() ? { negativePrompt: negativePrompt.trim() } : {}),
        width: rect.width,
        height: rect.height,
        modelId,
      })
      updateStage('idle')
      const raw: RawImage = {
        dataUrl: result.dataUrl,
        width: result.width,
        height: result.height,
        modelId: result.modelId || modelId,
      }
      setUnmatted(raw)
      if (matting && matteAvailable) {
        const matted = await runMatting(raw)
        if (matted) await commit({ ...raw, dataUrl: matted.dataUrl }, true)
      } else {
        await commit(raw, false)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      updateStage('idle')
      endBusy()
    }
  }

  const retryMatting = async (): Promise<void> => {
    if (!unmatted || busy) return
    beginBusy()
    setNotice('')
    try {
      const matted = await runMatting(unmatted)
      if (matted) await commit({ ...unmatted, dataUrl: matted.dataUrl }, true)
    } finally {
      endBusy()
    }
  }

  const continueUnmatted = async (): Promise<void> => {
    if (!unmatted || busy) return
    beginBusy()
    setNotice('')
    try {
      await commit(unmatted, false)
    } finally {
      endBusy()
    }
  }

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={cancel}>
      <div
        className="image-dialog image-region-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="拉框生图"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>
          拉框生图 · {rect.width} × {rect.height}
        </h2>
        <div className="image-gen-body">
          <div className="image-gen-field">
            <span>提示词</span>
            <textarea
              value={prompt}
              rows={3}
              autoFocus
              disabled={busy}
              placeholder="描述要放进选框里的一个物体，例如：一盏复古黄铜台灯，纯色背景"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <div className="image-gen-field">
            <span>负面提示词</span>
            <input
              type="text"
              value={negativePrompt}
              disabled={busy}
              onChange={(event) => setNegativePrompt(event.target.value)}
            />
          </div>
          <div className="image-dialog-row">
            <span>大小</span>
            <strong className="image-region-size">
              {rect.width} × {rect.height} px
            </strong>
            <em>由画布选框决定</em>
          </div>
          <div className="image-dialog-row">
            <span>模型</span>
            <select
              value={modelId}
              disabled={busy || loadingModels || models.length === 0}
              aria-label="拉框生图模型"
              onChange={(event) => setModelId(event.target.value)}
            >
              {loadingModels && <option value="">正在读取本地模型…</option>}
              {!loadingModels && models.length === 0 && (
                <option value="">未安装本地图片模型</option>
              )}
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>
          {!loadingModels && models.length === 0 && (
            <p className="image-dialog-hint">
              请先到 设置 → 图片模型 → 本地图片模型 下载或导入模型。
            </p>
          )}
          <div className="image-dialog-row">
            <span>抠图</span>
            <label className="image-region-toggle">
              <input
                type="checkbox"
                checked={matting}
                disabled={busy || downloading || !matteAvailable}
                onChange={(event) => setMatting(event.target.checked)}
              />
              <span>生成后自动抠图，保留透明背景（alpha）</span>
            </label>
          </div>
          {!matteAvailable && (
            <div className="image-dialog-row">
              <span>抠图模型</span>
              <em>未下载，生成结果将保持不透明</em>
              <button
                type="button"
                className="image-dialog-btn"
                disabled={busy || downloading}
                onClick={() => void downloadMatting()}
              >
                {downloading ? '下载中…' : '下载抠图模型'}
              </button>
            </div>
          )}
          {matting && matteAvailable && (
            <p className="image-dialog-hint">
              提示：描述单个完整物体并使用纯色背景，抠图效果更好。
            </p>
          )}
          {matteError && (
            <div role="alert">
              <p className="image-dialog-hint image-gen-error">抠图失败：{matteError}</p>
              <div className="image-dialog-actions">
                <button
                  type="button"
                  className="image-dialog-btn"
                  disabled={busy}
                  onClick={() => void retryMatting()}
                >
                  重试抠图
                </button>
                <button
                  type="button"
                  className="image-dialog-btn"
                  disabled={busy}
                  onClick={() => void continueUnmatted()}
                >
                  不抠图使用
                </button>
              </div>
            </div>
          )}
          {notice && (
            <p className="image-dialog-hint image-gen-error" role="alert">
              {notice}
            </p>
          )}
          {busy && (
            <p className="image-dialog-hint">
              {stage === 'matting'
                ? '正在抠图，请稍候…'
                : '正在生成图片… 已用时 ' + elapsed + ' 秒（本地模型生成期间请勿关闭窗口）'}
            </p>
          )}
        </div>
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
            {busy ? '生成中…' : '生成'}
          </button>
        </div>
      </div>
    </div>
  )
}
