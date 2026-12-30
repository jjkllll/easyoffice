import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { localModelsApi } from './local-models-api'
import type {
  LocalVideoGenerateResult,
  LocalVideoJobProgress,
  LocalVideoState,
} from '../../shared/local-video-api'

interface PickedImage {
  name: string
  dataUrl: string
}

function formatElapsed(ms: number): string {
  return `${Math.floor(ms / 1000)} 秒`
}

export function LocalVideoTestDialog({
  state,
  onClose,
}: {
  state: LocalVideoState
  onClose: () => void
}): React.JSX.Element {
  const bridge = localModelsApi()
  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [width, setWidth] = useState(1344)
  const [height, setHeight] = useState(768)
  const [frames, setFrames] = useState(56)
  const [fps, setFps] = useState(24)
  const [steps, setSteps] = useState(20)
  const [seed, setSeed] = useState(-1)
  const [initImage, setInitImage] = useState<PickedImage | null>(null)
  const [endImage, setEndImage] = useState<PickedImage | null>(null)
  const [refImages, setRefImages] = useState<PickedImage[]>([])
  const [loras, setLoras] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [progress, setProgress] = useState<LocalVideoJobProgress | null>(null)
  const [result, setResult] = useState<LocalVideoGenerateResult | null>(null)
  const [notice, setNotice] = useState('')
  const [savedPath, setSavedPath] = useState('')
  const busyRef = useRef(false)
  busyRef.current = busy

  const recipe = state.config.recipe
  const audioEnabled =
    state.slots.some((slot) => slot.id === 'audio_vae' && slot.selectedInstalled) === true
  const canGenerate = prompt.trim().length > 0 && !busy && state.ready && state.runtime.available

  useEffect(() => {
    const off = localModelsApi()?.onVideoProgress?.((event) => setProgress(event))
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

  const pickImage = async (apply: (image: PickedImage) => void): Promise<void> => {
    try {
      const picked = await localModelsApi()?.testPickVideoImage()
      if (!picked) return
      apply(picked)
      setNotice('')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const generate = async (): Promise<void> => {
    if (!canGenerate) return
    setBusy(true)
    setNotice('')
    setResult(null)
    setSavedPath('')
    setProgress({ phase: 'running', stage: 'queued' })
    try {
      const next = await bridge!.testGenerateVideo({
        prompt: prompt.trim(),
        ...(negativePrompt.trim() ? { negativePrompt: negativePrompt.trim() } : {}),
        width,
        height,
        videoFrames: frames,
        fps,
        steps,
        seed,
        ...(recipe === 'minimax-h3-ref2va'
          ? refImages.length
            ? { refImages: refImages.map((image) => image.dataUrl) }
            : {}
          : {
              ...(initImage ? { initImage: initImage.dataUrl } : {}),
              ...(endImage ? { endImage: endImage.dataUrl } : {}),
            }),
        ...(Object.keys(loras).length
          ? { loras: Object.entries(loras).map(([id, multiplier]) => ({ id, multiplier })) }
          : {}),
      })
      setResult(next)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const cancel = (): void => {
    if (busy) void localModelsApi()?.testCancelVideoGenerate()
    else onClose()
  }

  const save = async (): Promise<void> => {
    if (!result) return
    try {
      const ext =
        result.outputFormat === 'mp4'
          ? 'mp4'
          : result.outputFormat === 'avi'
            ? 'avi'
            : result.outputFormat === 'webp'
              ? 'webp'
              : 'webm'
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      const path = await localModelsApi()?.testSaveVideo({
        dataUrl: result.dataUrl,
        name: `AI视频-${stamp}.${ext}`,
      })
      setSavedPath(path ?? '')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(
    () => () => {
      if (busyRef.current) void localModelsApi()?.testCancelVideoGenerate()
    },
    [],
  )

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
        aria-label="本地视频生成测试"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="set-video-test-head">
          <div>
            <h3>本地视频生成测试</h3>
            <p className="set-llm-note">
              {recipe === 'minimax-h3-ref2va' ? 'MiniMax H3 Ref2VA' : 'MiniMax H3 FL2VA'}
              {` · ${state.slots.find((slot) => slot.id === 'diffusion_model')?.selectedLabel ?? '未选择主模型'}`}
            </p>
          </div>
          <button type="button" className="set-video-test-close" disabled={busy} onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="set-video-test-body">
          {!state.ready && (
            <p className="set-video-test-error">视频模型组件未就绪：{state.missing.join('；')}</p>
          )}
          <div className="set-video-test-field">
            <span>提示词</span>
            <textarea
              value={prompt}
              rows={3}
              autoFocus
              disabled={busy}
              placeholder="例如：雨夜霓虹街道上行走的猫，电影镜头感"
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

          {recipe === 'minimax-h3-ref2va' ? (
            <div className="set-video-test-field">
              <span>参考图（最多 8 张）</span>
              <div className="set-video-test-refs">
                {refImages.map((image, index) => (
                  <div className="set-video-test-ref" key={`${index}-${image.name}`}>
                    <img src={image.dataUrl} alt="" />
                    <span>{image.name}</span>
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() =>
                        setRefImages((current) => current.filter((_, i) => i !== index))
                      }
                    >
                      移除
                    </button>
                  </div>
                ))}
                {refImages.length < 8 && (
                  <button
                    type="button"
                    className="set-btn"
                    disabled={busy}
                    onClick={() =>
                      void pickImage((image) => setRefImages((current) => [...current, image]))
                    }
                  >
                    {refImages.length === 0 ? '选择参考图…' : '添加参考图…'}
                  </button>
                )}
              </div>
              <span className="set-llm-note">
                参考图在提示词中用 &lt;Picture 1&gt;、&lt;Picture 2&gt; 等引用，不能同时使用首尾帧。
              </span>
            </div>
          ) : (
            <div className="set-video-test-two">
              <div className="set-video-test-field">
                <span>首帧图（可选）</span>
                <div className="set-video-test-ref">
                  {initImage ? (
                    <>
                      <img src={initImage.dataUrl} alt="" />
                      <span>{initImage.name}</span>
                      <button
                        type="button"
                        className="set-btn"
                        disabled={busy}
                        onClick={() => setInitImage(null)}
                      >
                        移除
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() => void pickImage(setInitImage)}
                    >
                      选择首帧图…
                    </button>
                  )}
                </div>
              </div>
              <div className="set-video-test-field">
                <span>尾帧图（可选）</span>
                <div className="set-video-test-ref">
                  {endImage ? (
                    <>
                      <img src={endImage.dataUrl} alt="" />
                      <span>{endImage.name}</span>
                      <button
                        type="button"
                        className="set-btn"
                        disabled={busy}
                        onClick={() => setEndImage(null)}
                      >
                        移除
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busy}
                      onClick={() => void pickImage(setEndImage)}
                    >
                      选择尾帧图…
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="set-video-test-grid">
            <label className="set-video-test-field">
              <span>宽度（px）</span>
              <input
                type="number"
                min={64}
                max={4096}
                step={32}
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
                max={4096}
                step={32}
                value={height}
                disabled={busy}
                onChange={(event) => setHeight(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>帧数（H3 按 17n+5 对齐）</span>
              <input
                type="number"
                min={5}
                max={4096}
                value={frames}
                disabled={busy}
                onChange={(event) => setFrames(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>FPS</span>
              <input
                type="number"
                min={1}
                max={40}
                value={fps}
                disabled={busy}
                onChange={(event) => setFps(Number(event.target.value))}
              />
            </label>
            <label className="set-video-test-field">
              <span>步数</span>
              <input
                type="number"
                min={1}
                max={1000}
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

          <p className="set-llm-note">
            {audioEnabled
              ? 'Audio VAE 已选择：生成带同步音频的视频。'
              : '未选择 Audio VAE：将生成无声视频。'}
          </p>

          <div className="set-video-test-field">
            <span>LoRA（可选）</span>
            {state.loras.length === 0 ? (
              <span className="set-llm-note">尚未安装 LoRA，可在页面 LoRA 管理中导入。</span>
            ) : (
              state.loras.map((lora) => (
                <div className="set-video-test-lora" key={lora.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={loras[lora.id] !== undefined}
                      disabled={busy}
                      onChange={(event) =>
                        setLoras((current) => {
                          const next = { ...current }
                          if (event.target.checked) next[lora.id] = 1
                          else delete next[lora.id]
                          return next
                        })
                      }
                    />
                    {lora.name}
                  </label>
                  {loras[lora.id] !== undefined && (
                    <input
                      type="number"
                      step={0.1}
                      min={-10}
                      max={10}
                      value={loras[lora.id]}
                      disabled={busy}
                      aria-label={`${lora.name} 强度`}
                      onChange={(event) =>
                        setLoras((current) => ({
                          ...current,
                          [lora.id]: Number(event.target.value) || 0,
                        }))
                      }
                    />
                  )}
                </div>
              ))
            )}
          </div>

          {progress && busy && (
            <p className="set-llm-note">
              {progress.stage ? `阶段：${progress.stage}` : '正在排队…'}
              {progress.completed !== null && progress.completed !== undefined && progress.total
                ? `（${progress.completed}/${progress.total}）`
                : ''}
            </p>
          )}
          {busy && (
            <p className="set-llm-note">正在生成视频… 已用时 {formatElapsed(elapsed * 1000)}</p>
          )}
          {notice && (
            <p className="set-video-test-error" role="alert">
              {notice}
            </p>
          )}
          {result && (
            <div className="set-video-test-result">
              <video controls src={result.dataUrl} />
              <p className="set-llm-note">
                {result.outputFormat} · {result.frameCount} 帧 · {result.fps} FPS
              </p>
              <div className="set-video-test-actions">
                <button
                  type="button"
                  className="set-btn"
                  disabled={busy}
                  onClick={() => void save()}
                >
                  保存视频…
                </button>
                {savedPath && <span className="set-llm-note">已保存：{savedPath}</span>}
              </div>
            </div>
          )}
        </div>

        <div className="set-video-test-footer">
          <button type="button" className="set-btn" onClick={cancel}>
            {busy ? '取消生成' : '取消'}
          </button>
          <button
            type="button"
            className="set-btn primary"
            disabled={!canGenerate}
            onClick={() => void generate()}
          >
            {busy ? '生成中…' : '生成视频'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
