import {
  hasGeometry,
  MARK_COLORS,
  MARK_TOOLS,
  STICKERS,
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
}: {
  tool: MarkTool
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
}): React.JSX.Element {
  const drawn = strokes.filter(hasGeometry).length
  return (
    <div className="image-mark">
      <div className="image-adjust-head">
        <span>标记</span>
        <button type="button" className="image-adjust-reset" disabled={drawn === 0} onClick={onClear}>
          清除全部
        </button>
      </div>

      <div className="image-mark-tools">
        {MARK_TOOLS.map((entry) => (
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
          撤销最后一笔
        </button>
      </div>

      <p className="image-adjust-hint">
        在图片上拖动即可画；形状与文字点一下生效。已画 {drawn} 笔，撤销会整体清除标记。
      </p>
    </div>
  )
}
