import { useState } from 'react'
import type { Size } from './document'
import type { ModelId, ModelSpec } from '../../shared/ai-model'

/**
 * The image page: canvas size, an arbitrary rotation (straighten) and
 * background removal. Everything here is non-destructive — applying adds an op
 * and the values stay editable, so a straighten can be re-angled.
 */
export function ImagePanel({
  size,
  onCanvas,
  onStraighten,
  onCutoutColor,
  onPick,
  pickedColor,
  picking,
  models,
  modelId,
  modelStates,
  modelProgress,
  aiBusy,
  onModelPick,
  onModelDownload,
  onModelDelete,
  onAiCutout,
}: {
  size: Size
  /** remove the picked colour at this tolerance */
  onCutoutColor: (tolerance: number) => void
  /** arm the eyedropper */
  onPick: () => void
  pickedColor: [number, number, number] | null
  picking: boolean
  /** the weights this build knows about */
  models: readonly ModelSpec[]
  modelId: ModelId
  /** presence on disk per model id */
  modelStates: Record<string, { downloaded: boolean; size: string }>
  /** live download progress, null when idle */
  modelProgress: { received: number; total: number } | null
  aiBusy: boolean
  onModelPick: (id: ModelId) => void
  onModelDownload: () => void
  onModelDelete: () => void
  onAiCutout: () => void
  onCanvas: (next: {
    width: number
    height: number
    anchor: 'center' | 'top-left'
    fill: string
  }) => void
  onStraighten: (degrees: number, fill: string) => void
}): React.JSX.Element {
  const [canvasWidth, setCanvasWidth] = useState(String(size.width))
  const [canvasHeight, setCanvasHeight] = useState(String(size.height))
  const [anchor, setAnchor] = useState<'center' | 'top-left'>('center')
  const [fill, setFill] = useState('transparent')
  const [angle, setAngle] = useState(0)
  const [tolerance, setTolerance] = useState(30)

  /** the model the buttons act on */
  const selected = modelStates[modelId]
  const background = fill === 'transparent' ? '' : fill
  const canvasValid = Number(canvasWidth) > 0 && Number(canvasHeight) > 0

  return (
    <div className="image-image-panel">
      <div className="image-adjust-head">
        <span>图像</span>
        <span className="image-image-size">
          {size.width} × {size.height}
        </span>
      </div>

      <section className="image-image-section">
        <h3>画布大小</h3>
        <div className="image-adjust-row">
          <span className="image-adjust-label">宽 × 高</span>
          <input
            className="image-image-num"
            value={canvasWidth}
            aria-label="画布宽度"
            onChange={(event) => setCanvasWidth(event.target.value)}
          />
          <input
            className="image-image-num"
            value={canvasHeight}
            aria-label="画布高度"
            onChange={(event) => setCanvasHeight(event.target.value)}
          />
        </div>
        <div className="image-adjust-row">
          <span className="image-adjust-label">定位</span>
          <select
            className="image-image-select"
            value={anchor}
            aria-label="画布定位"
            onChange={(event) => setAnchor(event.target.value as 'center' | 'top-left')}
          >
            <option value="center">图片居中</option>
            <option value="top-left">图片左上</option>
          </select>
        </div>
        <div className="image-adjust-row">
          <span className="image-adjust-label">留白</span>
          <select
            className="image-image-select"
            value={fill}
            aria-label="画布留白"
            onChange={(event) => setFill(event.target.value)}
          >
            <option value="transparent">透明</option>
            <option value="#ffffff">白色</option>
            <option value="#000000">黑色</option>
          </select>
        </div>
        <button
          type="button"
          className="image-dialog-btn"
          disabled={!canvasValid}
          onClick={() =>
            onCanvas({
              width: Math.round(Number(canvasWidth)),
              height: Math.round(Number(canvasHeight)),
              anchor,
              fill: background,
            })
          }
        >
          应用画布大小
        </button>
      </section>

      <section className="image-image-section">
        <h3>任意角度</h3>
        <label className="image-adjust-row">
          <span className="image-adjust-label">角度</span>
          <input
            type="range"
            min={-45}
            max={45}
            step={0.5}
            value={angle}
            aria-label="旋转角度"
            onChange={(event) => setAngle(Number(event.target.value))}
          />
          <em>{angle.toFixed(1)}°</em>
        </label>
        <button
          type="button"
          className="image-dialog-btn"
          disabled={angle === 0}
          onClick={() => onStraighten(angle, background)}
        >
          按此角度旋转
        </button>
        <p className="image-adjust-hint">旋转后画布扩到外接矩形，画面不会被切掉。</p>
      </section>

      <section className="image-image-section">
        <h3>去背景</h3>
        {/* the colour the tolerance is measured from: its own box, then the
            eyedropper that fills it, then the slider and the cutout button */}
        <label className="image-adjust-row image-cutout-colour-row">
          <span className="image-adjust-label">颜色</span>
          <span
            className={`image-cutout-colour${pickedColor ? '' : ' empty'}`}
            style={pickedColor ? { background: `rgb(${pickedColor.join(' ')})` } : undefined}
            aria-label="取色颜色"
            title={pickedColor ? `rgb(${pickedColor.join(', ')})` : '还没有取色'}
          />
          <button
            type="button"
            className={`image-dialog-btn${picking ? ' primary' : ''}`}
            aria-label="取色"
            title="在图片上点一下取色"
            onClick={onPick}
          >
            {picking ? '取色中…' : '取色'}
          </button>
        </label>
        <label className="image-adjust-row">
          <span className="image-adjust-label">容差</span>
          <input
            type="range"
            min={1}
            max={100}
            value={tolerance}
            aria-label="去背景容差"
            onChange={(event) => setTolerance(Number(event.target.value))}
          />
          <em>{tolerance}</em>
        </label>
        <button
          type="button"
          className="image-dialog-btn primary"
          disabled={!pickedColor || picking}
          onClick={() => onCutoutColor(tolerance)}
        >
          抠图
        </button>
        <p className="image-adjust-hint">
          先点「取色」，再在图片上点要去掉的颜色，色框会显示取到的颜色；调容差后点「抠图」，与
          这个颜色接近、且与边缘连通的区域会变透明。导出 PNG 保留透明。
        </p>

        <div className="image-ai-cutout">
          <div className="image-adjust-head">
            <span>AI 去背景</span>
            <span className="image-image-size">
              {selected?.downloaded ? `已下载 ${selected.size}` : '未下载'}
            </span>
          </div>
          {/* two weights: the light one runs anywhere, the big one is sharper */}
          <div className="image-ai-models">
            {models.map((model) => (
              <button
                key={model.id}
                type="button"
                className={`image-ai-model${model.id === modelId ? ' on' : ''}`}
                aria-pressed={model.id === modelId}
                disabled={aiBusy}
                onClick={() => onModelPick(model.id)}
                title={model.note}
              >
                <strong>{model.label}</strong>
                <small>{modelStates[model.id]?.downloaded ? '已下载' : model.note}</small>
              </button>
            ))}
          </div>
          {modelProgress ? (
            <div className="image-model-progress">
              <span
                className="image-model-progress-bar"
                style={{
                  width: `${
                    modelProgress.total > 0
                      ? Math.min(100, Math.round((modelProgress.received / modelProgress.total) * 100))
                      : 0
                  }%`,
                }}
              />
              <em>
                {modelProgress.total > 0
                  ? `${Math.min(100, Math.round((modelProgress.received / modelProgress.total) * 100))}%`
                  : '连接中…'}
              </em>
            </div>
          ) : null}
          <div className="image-cutout-methods">
            {selected?.downloaded ? (
              <>
                <button
                  type="button"
                  className="image-dialog-btn primary"
                  disabled={aiBusy}
                  onClick={onAiCutout}
                >
                  {aiBusy ? '识别中…' : 'AI 去背景'}
                </button>
                <button type="button" className="image-dialog-btn" onClick={onModelDelete}>
                  删除模型
                </button>
              </>
            ) : (
              <button
                type="button"
                className="image-dialog-btn"
                disabled={modelProgress !== null}
                onClick={onModelDownload}
              >
                {modelProgress ? '下载中…' : '下载模型（BiRefNet lite，约 204 MB）'}
              </button>
            )}
          </div>
          <p className="image-adjust-hint">
            本地运行，图片不上传。第一次要先下载权重（自动选择国内镜像或 HuggingFace，镜像优先）；
            下载后离线可用。12 MP 的图大约需要几秒。
          </p>
        </div>
      </section>
    </div>
  )
}