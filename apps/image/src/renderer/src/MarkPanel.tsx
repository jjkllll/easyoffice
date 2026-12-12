import { useState } from 'react'
import { type Rect, type Size } from './document'

/** Crop ratios; `0` means "the picture's own ratio". */
const CROP_RATIOS: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: '自由', value: null },
  { label: '原图', value: 0 },
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '3:2', value: 3 / 2 },
]
import {
  hasGeometry,
  MARK_COLORS,
  MARK_PAINTS,
  MARK_SHAPES,
  STICKERS,
  type MarkPaint,
  type MarkShape,
  type MarkTool,
  type StickerId,
  type Stroke,
} from './mark'


/**
 * The marking page: pick a tool, a colour, a width and an opacity; the drawing
 * itself happens on the canvas overlay. Shapes and text use the same controls,
 * so there is one place to look for "how thick / what colour".
 */
export function MarkPanel({
  tool,
  shape,
  paint,
  onShape,
  onPaint,
  color,
  size,
  opacity,
  text,
  strokes,
  sticker,
  onSticker,
  onTool,
  onColor,
  onSize,
  onOpacity,
  onText,
  onClear,
  onUndoStroke,
  crop,
  docSize,
  cropRatio,
  onCropStart,
  onCropApply,
  onCropCancel,
  onCropRatio,
  onCropSelectAll,
}: {
  tool: MarkTool
  shape: MarkShape
  paint: MarkPaint
  onShape: (shape: MarkShape) => void
  onPaint: (paint: MarkPaint) => void
  color: string
  size: number
  opacity: number
  text: string
  strokes: Stroke[]
  sticker: StickerId
  onSticker: (sticker: StickerId) => void
  onTool: (tool: MarkTool) => void
  onColor: (color: string) => void
  onSize: (size: number) => void
  onOpacity: (opacity: number) => void
  onText: (text: string) => void
  onClear: () => void
  onUndoStroke: () => void
  /** the crop frame currently on the canvas, or null */
  crop: Rect | null
  docSize: Size
  cropRatio: number | null
  onCropStart: () => void
  onCropApply: () => void
  onCropCancel: () => void
  onCropRatio: (value: number | null) => void
  onCropSelectAll: () => void
}): React.JSX.Element {
  const drawn = strokes.filter(hasGeometry).length
  const [paletteOpen, setPaletteOpen] = useState(false)
  return (
    <div className="image-mark">
      <div className="image-adjust-head">
        <span>裁剪</span>
        {crop ? (
          <button type="button" className="image-adjust-reset" onClick={onCropCancel}>
            取消
          </button>
        ) : null}
      </div>

      {crop ? (
        <div className="image-crop-controls">
          <p className="image-mark-hint">
            在图上拖动选框：拖角改大小、拖框内移动、框外重新拉一个。框外内容会被删掉。
          </p>
          <div className="image-crop-ratios">
            {CROP_RATIOS.map((preset) => {
              const resolved = preset.value === 0 ? docSize.width / docSize.height : preset.value
              return (
                <button
                  key={preset.label}
                  type="button"
                  className={`image-crop-ratio${cropRatio === resolved ? ' on' : ''}`}
                  onClick={() => onCropRatio(preset.value)}
                >
                  {preset.label}
                </button>
              )
            })}
          </div>
          <p className="image-mark-hint">
            选区 {Math.round(crop.width)} × {Math.round(crop.height)} px
          </p>
          <div className="image-crop-actions">
            <button type="button" className="image-dialog-btn" onClick={onCropSelectAll}>
              全选
            </button>
            <button type="button" className="image-dialog-btn primary" onClick={onCropApply}>
              应用裁剪
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="image-crop-start"
          onClick={onCropStart}
          disabled={docSize.width <= 0}
        >
          开始裁剪
        </button>
      )}

      <div className="image-adjust-head">
        <span>标记</span>
        <button type="button" className="image-adjust-reset" disabled={drawn === 0} onClick={onClear}>
          清除全部
        </button>
      </div>

      {/* two independent choices: the path, and what is painted along it */}
      <div className="image-mark-group" role="group" aria-label="轨迹">
        <span className="image-mark-group-label">轨迹</span>
        <div className="image-mark-tools">
          {MARK_SHAPES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`image-mark-tool${tool === 'paint' && shape === entry.id ? ' on' : ''}`}
              aria-pressed={tool === 'paint' && shape === entry.id}
              onClick={() => onShape(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <div className="image-mark-group" role="group" aria-label="内容">
        <span className="image-mark-group-label">内容</span>
        <div className="image-mark-tools">
          {MARK_PAINTS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`image-mark-tool${tool === 'paint' && paint === entry.id ? ' on' : ''}`}
              aria-pressed={tool === 'paint' && paint === entry.id}
              onClick={() => onPaint(entry.id)}
            >
              {/* the colour entry carries its own box: click the box to choose */}
              {entry.id === 'color' ? (
                <span
                  className="image-mark-colour-box"
                  style={{ background: color }}
                  aria-label="当前颜色"
                  title="点击选择颜色"
                  onClick={(event) => {
                    // picking a colour must not change the active tool: a sticker
                    // or text the user is placing stays selected
                    event.stopPropagation()
                    setPaletteOpen((open) => !open)
                  }}
                />
              ) : null}
              {entry.label}
            </button>
          ))}
        </div>
        {paletteOpen ? (
          <div className="image-mark-palette" role="listbox" aria-label="色板">
            {MARK_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                role="option"
                aria-selected={swatch === color}
                className={`image-mark-swatch${swatch === color ? ' on' : ''}`}
                style={{ background: swatch }}
                aria-label={swatch}
                onClick={() => {
                  onColor(swatch)
                  setPaletteOpen(false)
                }}
              />
            ))}
            <label className="image-mark-swatch-custom" title="自定义颜色">
              <input
                type="color"
                aria-label="自定义颜色"
                value={color}
                onChange={(event) => onColor(event.target.value)}
              />
              +
            </label>
          </div>
        ) : null}
      </div>

      {/* text and stickers are placed, not painted: their own entries */}
      <div className="image-mark-tools">
        {[
          { tool: 'text' as const, label: '文字' },
          { tool: 'sticker' as const, label: '贴纸' },
        ].map((entry) => (
          <button
            key={entry.tool}
            type="button"
            className={`image-mark-tool${tool === entry.tool ? ' on' : ''}`}
            onClick={() => onTool(entry.tool)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {tool === 'sticker' && (
        <div className="image-mark-stickers">
          {STICKERS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`image-mark-sticker${sticker === entry.id ? ' on' : ''}`}
              onClick={() => onSticker(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}

      {tool === 'text' && (
        <label className="image-adjust-row">
          <span className="image-adjust-label">文字</span>
          <input
            className="image-mark-text"
            value={text}
            placeholder="输入后点击图片放置"
            aria-label="标记文字"
            onChange={(event) => onText(event.target.value)}
          />
        </label>
      )}

      <div className="image-mark-colors">
        {MARK_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            className={`image-mark-swatch${color === swatch ? ' on' : ''}`}
            style={{ background: swatch }}
            aria-label={`颜色 ${swatch}`}
            onClick={() => onColor(swatch)}
          />
        ))}
      </div>

      <label className="image-adjust-row">
        <span className="image-adjust-label">粗细</span>
        <input
          type="range"
          min={1}
          max={80}
          value={size}
          aria-label="笔画粗细"
          onChange={(event) => onSize(Number(event.target.value))}
        />
        <em>{size}</em>
      </label>

      <label className="image-adjust-row">
        <span className="image-adjust-label">不透明度</span>
        <input
          type="range"
          min={10}
          max={100}
          value={Math.round(opacity * 100)}
          aria-label="笔画不透明度"
          onChange={(event) => onOpacity(Number(event.target.value) / 100)}
        />
        <em>{Math.round(opacity * 100)}</em>
      </label>

      <div className="image-mark-actions">
        <button type="button" className="image-dialog-btn" disabled={drawn === 0} onClick={onUndoStroke}>
          撤销一笔
        </button>
      </div>

      <p className="image-adjust-hint">
        在图片上拖动即可画；形状与文字点一下生效。已画 {drawn} 笔，撤销会整体清除标记。
      </p>
    </div>
  )
}