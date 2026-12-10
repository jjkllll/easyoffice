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
}: {
  size: Size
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
        <button type="button" className="image-dialog-btn" onClick={() => onCutout(tolerance)}>
          从边缘去背景
        </button>
        <p className="image-adjust-hint">
          与四角颜色接近、且与边缘连通的区域会变透明；容差越大去掉越多。导出 PNG 保留透明。
        </p>
      </section>
    </div>
  )
}
