import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  localModelsApi,
  type ImageModelState,
  type ImageTestGenerateResult,
} from './local-models-api'

/**
 * Preview-only test dialog for the local image generation runtime. Opened from
 * Settings › 图片模型 › 本地图片模型 (the former "检测" button). Generated images
 * are shown in the dialog and never saved to disk.
 */
export function ImageTestDialog({
  models,
  defaultModel,
  onClose,
}: {
  models: ImageModelState[]
  defaultModel: string
  onClose: () => void
}): React.JSX.Element {
  const bridge = localModelsApi()
  const installedModels = useMemo(() => models.filter((model) => model.installed), [models])
  const [modelId, setModelId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [width, setWidth] = useState(512)
  const [height, setHeight] = useState(512)
  const [steps, setSteps] = useState(20)
  const [seed, setSeed] = useState(-1)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [result, setResult] = useState<ImageTestGenerateResult | null>(null)
  const [notice, setNotice] = useState('')
  const busyRef = useRef(false)
  busyRef.current = busy

  useEffect(() => {
    if (installedModels.some((model) => model.id === modelId)) return
    const preferred = installedModels.some((model) => model.id === defaultModel)
      ? defaultModel
      : (installedModels[0]?.id ?? '')
    setModelId(preferred)
  }, [defaultModel, installedModels, modelId])

  useEffect(() => {
    if (!busy) return
    const started = Date.now()
    setElapsed(0)
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [busy])

  useEffect(() => {
    return () => {
      if (busyRef.current) void localModelsApi()?.testCancelImageGenerate()
    }
  }, [])

  const generate = async (): Promise<void> => {
    if (!bridge || busy || !prompt.trim() || !modelId) return
    setBusy(true)
    setNotice('')
    setResult(null)
    try {
      const next = await bridge.testGenerateImage({
        prompt: prompt.trim(),
        ...(negativePrompt.trim() ? { negativePrompt: negativePrompt.trim() } : {}),
        width,
        height,
        steps,
        seed,
        modelId,
      })
      setResult(next)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const cancel = (): void => {
    if (busy) void localModelsApi()?.testCancelImageGenerate()
    else onClose()
  }

  const canGenerate =
    prompt.trim().length > 0 && !busy && installedModels.length > 0 && modelId !== ''

  return createPortal(
    <div
      className="set-video-test-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="set-video-test-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="本地图片生成测试"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="set-video-test-head">
          <div>
            <h3>本地图片生成测试</h3>
            <p className="set-llm-note">
              仅用于测试本地生图功能是否正常运行：生成结果只在这里预览，不会保存。
            </p>
          </div>
          <button type="button" className="set-video-test-close" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="set-video-test-body">
          {installedModels.length === 0 && (
            <p className="set-video-test-error">
              尚未安装本地生图模型，请先在上方模型列表中下载或导入一个模型。
            </p>
          )}
          <label className="set-video-test-field">
            <span>模型</span>
            <select
              value={modelId}
              disabled={busy || installedModels.length === 0}
              onChange={(event) => setModelId(event.target.value)}
            >
              {installedModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                  {model.imported ? '（导入）' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="set-video-test-field">
            <span>提示词</span>
            <textarea
              value={prompt}
              rows={3}
              autoFocus
              disabled={busy}
              placeholder="例如：一只在草地上的橘猫，阳光明媚"
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <div className="set-video-test-field">
            <span>负面提示词（可选）</span>
            <input
              type="text"
              value={negativePrompt}
              disabled={busy}
              placeholder="不想出现的内容"
              onChange={(event) => setNegativePrompt(event.target.value)}
            />
          </div>
          <div className="set-video-test-grid">
            <label className="set-video-test-field">
              <span>宽度（px）</span>
              <input
                type="number"
                min={64}
                max={2048}
                step={64}
                value={width}
                disabled={busy}
                onChange={(event) => setWidth(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>高度（px）</span>
              <input
                type="number"
                min={64}
                max={2048}
                step={64}
                value={height}
                disabled={busy}
                onChange={(event) => setHeight(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>步数</span>
              <input
                type="number"
                min={1}
                max={60}
                value={steps}
                disabled={busy}
                onChange={(event) => setSteps(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>种子（-1 随机）</span>
              <input
                type="number"
                value={seed}
                disabled={busy}
                onChange={(event) => setSeed(Number(event.target.value))}
              />
            </label>
          </div>

          {busy && (
            <p className="set-llm-note">正在生成图片… 已用时 {elapsed} 秒（首次加载模型较慢）</p>
          )}
          {notice && (
            <p className="set-video-test-error" role="alert">
              {notice}
            </p>
          )}
          {result && (
            <div className="set-video-test-result">
              <img className="set-image-test-preview" src={result.dataUrl} alt="本地生图预览" />
              <p className="set-llm-note">
                {result.modelId} · {result.width} × {result.height} · 仅预览，未保存到磁盘
              </p>
            </div>
          )}
        </div>

        <div className="set-video-test-footer">
          <button type="button" className="set-video-test-close" onClick={cancel}>
            {busy ? '取消生成' : '取消'}
          </button>
          <button
            type="button"
            className="set-btn primary"
            disabled={!canGenerate}
            onClick={() => void generate()}
          >
            {busy ? '生成中…' : '生成图片'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
