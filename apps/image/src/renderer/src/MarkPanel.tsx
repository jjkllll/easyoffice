import { useState } from 'react'
import { PanelSection } from './PanelSection'
import { SizeSection, type ImageSizeControls } from './SizeSection'
import { CutoutSection } from './CutoutSection'
import type { ModelId, ModelSpec } from '../../shared/ai-model'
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
 * The 操作 page. Four siblings, the same level as 裁剪 above them:
 *
 *  - 轨迹 / 内容: the two choices a paint stroke needs (path, then what paints
 *    along it), with the shared width and opacity;
 *  - 文字 / 贴纸: placed objects. They are not painted along a path, so each
 *    carries its own colour, size and opacity.
 */
export type SectionId = 'crop' | 'size' | 'cutout' | 'mark' | 'text' | 'sticker'

export function MarkPanel({
  openSection,
  onOpenSection,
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
  textStyle,
  onTextStyle,
  stickerStyle,
  onStickerStyle,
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
  imageSize,
  cutout,
  mask,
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
  /** which section is expanded (app state, so a tab switch keeps it) */
  openSection: SectionId | null
  onOpenSection: (section: SectionId | null) => void
  onColor: (color: string) => void
  onSize: (size: number) => void
  onOpacity: (opacity: number) => void
  onText: (text: string) => void
  /** text is placed, so it carries its own colour, size and opacity */
  textStyle: { color: string; size: number; opacity: number }
  onTextStyle: (next: Partial<{ color: string; size: number; opacity: number }>) => void
  /** stickers are placed too, and style independently of the text */
  stickerStyle: { color: string; size: number; opacity: number }
  onStickerStyle: (next: Partial<{ color: string; size: number; opacity: number }>) => void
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
  /** 图片尺寸: width/height, scale, lock ratio, rotate, output format */
  imageSize: ImageSizeControls
  /** 去背景: the colour cutout and the local AI matting, now a sibling of 裁剪 */
  cutout: {
    onCutoutColor: (tolerance: number) => void
    onPick: () => void
    pickedColor: [number, number, number] | null
    picking: boolean
    models: readonly ModelSpec[]
    modelId: ModelId
    modelStates: Record<string, { downloaded: boolean; size: string; bundled?: boolean }>
    modelProgress: { received: number; total: number } | null
    aiBusy: boolean
    aiElapsed: number
    onAiCancel: () => void
    onModelPick: (id: ModelId) => void
    onModelDownload: () => void
    onModelDelete: () => void
    onAiCutout: () => void
  }
  /** mask of the active raster layer; selecting the 蒙版 content creates one if absent */
  mask: { hasMask: boolean; onRemove: () => void }
}): React.JSX.Element {
  const drawn = strokes.filter(hasGeometry).length
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [textPalette, setTextPalette] = useState(false)
  const [stickerPalette, setStickerPalette] = useState(false)
  /**
   * The five sections are exclusive: one open at a time, so the panel never
   * turns into a long scroll and the canvas only ever shows one tool's settings.
   * The open one lives in the app (not here) so switching side tab and coming
   * back reopens the same section instead of snapping to 标记.
   */
  const sectionProps = (id: SectionId) => ({
    open: openSection === id,
    // clicking the open section closes it: "one open at a time" includes none
    onToggle: () => onOpenSection(openSection === id ? null : id),
  })
  return (
    <div className="image-mark">
      <PanelSection
        title="裁剪"
        {...sectionProps('crop')}
        action={
          crop ? (
            <button type="button" className="image-adjust-reset" onClick={onCropCancel}>
              取消
            </button>
          ) : null
        }
      >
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
      </PanelSection>

      <PanelSection title="图片尺寸" {...sectionProps('size')}>
        <SizeSection {...imageSize} />
      </PanelSection>

      {/* 去背景: same shell as the other four, so the page reads as one list */}
      <PanelSection title="去背景" {...sectionProps('cutout')}>
        <CutoutSection {...cutout} />
      </PanelSection>

      <PanelSection
        title="标记"
        {...sectionProps('mark')}
        active={tool === 'paint'}
        action={
          <button
            type="button"
            className="image-adjust-reset"
            disabled={drawn === 0}
            onClick={onClear}
          >
            清除全部
          </button>
        }
      >
        {/* 轨迹: what the pointer traces */}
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

        {/* 内容: what is painted along the path */}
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
                {entry.id === 'color' ? (
                  <span
                    className="image-mark-colour-box"
                    style={{ background: color }}
                    aria-label="当前颜色"
                    title="点击选择颜色"
                    onClick={(event) => {
                      // choosing a colour must not change the active tool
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
            <ColourPalette colour={color} onColour={onColor} onDone={() => setPaletteOpen(false)} />
          ) : null}
          {tool === 'paint' && paint === 'mask' ? (
            <>
              <p className="image-mark-hint">
                蒙版默认为白色（全部可见）；在画布上涂抹会把涂过的地方隐藏，选择其他内容可继续编辑像素。
              </p>
              {mask.hasMask && (
                <button type="button" className="image-adjust-reset" onClick={mask.onRemove}>
                  删除蒙版
                </button>
              )}
            </>
          ) : null}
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

        {/* 文字: a placed object, with its own colour, size and opacity */}
      </PanelSection>

      <PanelSection
        title="文字"
        {...sectionProps('text')}
        active={tool === 'text'}
        action={
          <button
            type="button"
            className={`image-mark-tool${tool === 'text' ? ' on' : ''}`}
            aria-pressed={tool === 'text'}
            onClick={() => onTool('text')}
          >
            用文字
          </button>
        }
      >
        <label className="image-adjust-row">
          <span className="image-adjust-label">内容</span>
          <input
            className="image-mark-text"
            value={text}
            placeholder="输入后点击图片放置"
            aria-label="标记文字"
            onChange={(event) => onText(event.target.value)}
          />
        </label>
        <label className="image-adjust-row">
          <span className="image-adjust-label">颜色</span>
          <span
            className="image-mark-colour-box"
            style={{ background: textStyle.color }}
            aria-label="文字颜色"
            title="点击选择文字颜色"
            onClick={() => setTextPalette((open) => !open)}
          />
          <em>{textStyle.color}</em>
        </label>
        {textPalette ? (
          <ColourPalette
            colour={textStyle.color}
            onColour={(next) => onTextStyle({ color: next })}
            onDone={() => setTextPalette(false)}
          />
        ) : null}
        <label className="image-adjust-row">
          <span className="image-adjust-label">大小</span>
          <input
            type="range"
            min={1}
            max={40}
            value={textStyle.size}
            aria-label="文字大小"
            onChange={(event) => onTextStyle({ size: Number(event.target.value) })}
          />
          <em>{textStyle.size}</em>
        </label>
        <label className="image-adjust-row">
          <span className="image-adjust-label">不透明度</span>
          <input
            type="range"
            min={10}
            max={100}
            value={Math.round(textStyle.opacity * 100)}
            aria-label="文字不透明度"
            onChange={(event) => onTextStyle({ opacity: Number(event.target.value) / 100 })}
          />
          <em>{Math.round(textStyle.opacity * 100)}</em>
        </label>
      </PanelSection>

      {/* 贴纸: also a placed object, with its own styling */}
      <PanelSection
        title="贴纸"
        {...sectionProps('sticker')}
        active={tool === 'sticker'}
        action={
          <button
            type="button"
            className={`image-mark-tool${tool === 'sticker' ? ' on' : ''}`}
            aria-pressed={tool === 'sticker'}
            onClick={() => onTool('sticker')}
          >
            用贴纸
          </button>
        }
      >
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
        <label className="image-adjust-row">
          <span className="image-adjust-label">颜色</span>
          <span
            className="image-mark-colour-box"
            style={{ background: stickerStyle.color }}
            aria-label="贴纸颜色"
            title="点击选择贴纸颜色"
            onClick={() => setStickerPalette((open) => !open)}
          />
          <em>{stickerStyle.color}</em>
        </label>
        {stickerPalette ? (
          <ColourPalette
            colour={stickerStyle.color}
            onColour={(next) => onStickerStyle({ color: next })}
            onDone={() => setStickerPalette(false)}
          />
        ) : null}
        <label className="image-adjust-row">
          <span className="image-adjust-label">大小</span>
          <input
            type="range"
            min={1}
            max={40}
            value={stickerStyle.size}
            aria-label="贴纸大小"
            onChange={(event) => onStickerStyle({ size: Number(event.target.value) })}
          />
          <em>{stickerStyle.size}</em>
        </label>
        <label className="image-adjust-row">
          <span className="image-adjust-label">不透明度</span>
          <input
            type="range"
            min={10}
            max={100}
            value={Math.round(stickerStyle.opacity * 100)}
            aria-label="贴纸不透明度"
            onChange={(event) => onStickerStyle({ opacity: Number(event.target.value) / 100 })}
          />
          <em>{Math.round(stickerStyle.opacity * 100)}</em>
        </label>
      </PanelSection>

      <div className="image-mark-actions">
        <button
          type="button"
          className="image-dialog-btn"
          disabled={drawn === 0}
          onClick={onUndoStroke}
        >
          撤销一笔
        </button>
      </div>

      <p className="image-adjust-hint">
        先选轨迹（画什么形状），再选内容（用什么画），然后在图片上拖动。文字与贴纸点一下放置。 已画{' '}
        {drawn} 笔。
      </p>
    </div>
  )
}
/** the swatch grid + the OS colour picker, shared by the three colour boxes */
function ColourPalette({
  colour,
  onColour,
  onDone,
}: {
  colour: string
  onColour: (colour: string) => void
  onDone: () => void
}): React.JSX.Element {
  return (
    <div className="image-mark-palette" role="listbox" aria-label="色板">
      {MARK_COLORS.map((swatch) => (
        <button
          key={swatch}
          type="button"
          role="option"
          aria-selected={swatch === colour}
          className={`image-mark-swatch${swatch === colour ? ' on' : ''}`}
          style={{ background: swatch }}
          aria-label={swatch}
          onClick={() => {
            onColour(swatch)
            onDone()
          }}
        />
      ))}
      <label className="image-mark-swatch-custom" title="自定义颜色">
        <input
          type="color"
          aria-label="自定义颜色"
          value={colour}
          onChange={(event) => onColour(event.target.value)}
        />
        +
      </label>
    </div>
  )
}
