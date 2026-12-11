import { useState } from 'react'
import type { Size } from './document'

/**
 * The image page: canvas size, an arbitrary rotation (straighten) and
 * background removal. Everything here is non-destructive — applying adds an op
 * and the values stay editable, so a straighten can be re-angled.
 */
export function ImagePanel({
  size,
  onCanvas,
  onStraighten,
  onCutout,
  onCutoutColor,
  pickedColor,
  picking,
  modelState,
  modelProgress,
  aiBusy,
  onModelDownload,
  onModelDelete,
  onAiCutout,
}: {
  size: Size
  /** remove the colour under the eyedropper instead of the sampled background */
  onCutoutColor: (tolerance: number) => void
  pickedColor: [number, number, number] | null
  picking: boolean
  /** the downloaded BiRefNet weight (or not) */
  modelState: { downloaded: boolean; size: string }
  /** live download progress, null when idle */
  modelProgress: { received: number; total: number } | null
  aiBusy: boolean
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
  onCutout: (tolerance: number) => void
}): React.JSX.Element {
  const [canvasWidth, setCanvasWidth] = useState(String(size.width))
  const [canvasHeight, setCanvasHeight] = useState(String(size.height))
  const [anchor, setAnchor] = useState<'center' | 'top-left'>('center')
  const [fill, setFill] = useState('transparent')
  const [angle, setAngle] = useState(0)
  const [tolerance, setTolerance] = useState(30)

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
        <div className="image-cutout-methods">
          <button type="button" className="image-dialog-btn" onClick={() => onCutout(tolerance)}>
            自动（边缘取色）
          </button>
          <button
            type="button"
            className={`image-dialog-btn${picking ? ' primary' : ''}`}
            // no colour picked yet: this arms the eyedropper; after a pick it
            // applies the removal at the current tolerance
            onClick={() => onCutoutColor(tolerance)}
          >
            {picking ? '点图片取色…' : '取色去背景'}
          </button>
        </div>
        {pickedColor ? (
          <p className="image-adjust-hint">
            已取色
            <span
              className="image-cutout-swatch"
              style={{ background: `rgb(${pickedColor.join(' ')})` }}
              aria-hidden="true"
            />
            ，按上面的容差把它去掉。
          </p>
        ) : null}
        <p className="image-adjust-hint">
          自动：与四角颜色接近、且与边缘连通的区域变透明。取色：先点「取色去背景」，再点图上要去掉的
          颜色，然后按容差去除。容差越大去掉越多；导出 PNG 保留透明。
        </p>

        <div className="image-ai-cutout">
          <div className="image-adjust-head">
            <span>AI 去背景</span>
            <span className="image-image-size">
              {modelState.downloaded ? `模型已下载 ${modelState.size}` : '模型未下载'}
            </span>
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
            {modelState.downloaded ? (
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