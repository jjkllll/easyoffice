/**
 * 图片尺寸: width/height, scale, aspect lock, quarter-turn rotation and output
 * format — the content that used to live in its own dialog, now a section of
 * the 操作 page between 裁剪 and 去背景. Every geometry change previews live on
 * the whole canvas and settles one undo step when the gesture ends.
 */
import { useEffect, useRef, useState } from 'react'
import type { Size } from './document'
import { EXPORT_FORMATS, type ExportFormat } from './export'
import { heightForWidth, scaledSize, widthForHeight } from './size-dialog'

export interface ImageSizeControls {
  /** the document's current (live) size */
  size: Size
  initialFormat?: ExportFormat
  /** preview a resize of the whole canvas without recording a history row yet */
  onPreview: (width: number, height: number) => void
  /** settle the current live preview as one undo step */
  onCommit: () => void
  /** rotate the whole canvas a quarter turn (immediate, undoable) */
  onRotate: (turns: 1 | 2 | 3) => void
  /** pick the export format (live) */
  onFormat: (format: ExportFormat) => void
}

export function SizeSection({
  size,
  initialFormat = 'jpeg',
  onPreview,
  onCommit,
  onRotate,
  onFormat,
}: ImageSizeControls): React.JSX.Element {
  const [width, setWidth] = useState(String(size.width))
  const [height, setHeight] = useState(String(size.height))
  const [lockAspect, setLockAspect] = useState(true)
  const [format, setFormat] = useState<ExportFormat>(initialFormat)
  const [percent, setPercent] = useState(100)
  /** a dimension box is being typed in: the live size echo must not overwrite the draft */
  const editingRef = useRef(false)
  /** the size the current ratio lock / typing gesture is measured against */
  const ratioBaseRef = useRef<Size>(size)
  /** the size the current scale-slider drag is measured against */
  const sliderBaseRef = useRef<Size | null>(null)
  // the committed/live document size moved (open image, crop, rotate, undo, …):
  // sync the boxes while the user is not typing
  useEffect(() => {
    if (editingRef.current) return
    setWidth(String(size.width))
    setHeight(String(size.height))
  }, [size.width, size.height])
  useEffect(() => setFormat(initialFormat), [initialFormat])
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  // leaving the section (collapse / switch tab) settles an in-flight preview
  useEffect(() => () => commitRef.current(), [])
  const widthNum = Number(width)
  const heightNum = Number(height)
  const valid =
    Number.isFinite(widthNum) && widthNum >= 1 && Number.isFinite(heightNum) && heightNum >= 1
  const shownPercent = Math.min(400, Math.max(5, Math.round(percent)))

  const startDimensionEdit = () => {
    editingRef.current = true
    ratioBaseRef.current = size
    setPercent(100)
  }
  const finishDimensionEdit = () => {
    if (!editingRef.current) return
    editingRef.current = false
    onCommit()
    setPercent(100)
    setWidth(String(size.width))
    setHeight(String(size.height))
  }
  const changeWidth = (raw: string) => {
    setWidth(raw)
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) return
    const nextHeight = lockAspect ? heightForWidth(ratioBaseRef.current, value) : heightNum
    if (lockAspect) setHeight(String(nextHeight))
    if (Number.isFinite(nextHeight) && nextHeight > 0) onPreview(value, nextHeight)
  }
  const changeHeight = (raw: string) => {
    setHeight(raw)
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) return
    const nextWidth = lockAspect ? widthForHeight(ratioBaseRef.current, value) : widthNum
    if (lockAspect) setWidth(String(nextWidth))
    if (Number.isFinite(nextWidth) && nextWidth > 0) onPreview(nextWidth, value)
  }
  const changeLock = (next: boolean) => {
    setLockAspect(next)
    if (!next) return
    const base = size
    if (Number.isFinite(widthNum) && widthNum > 0) {
      const nextHeight = heightForWidth(base, widthNum)
      setHeight(String(nextHeight))
      if (nextHeight !== heightNum) onPreview(widthNum, nextHeight)
    }
  }
  const setScalePercent = (value: number) => {
    setPercent(value)
    if (!sliderBaseRef.current) sliderBaseRef.current = size
    const next = scaledSize(sliderBaseRef.current, value)
    setWidth(String(next.width))
    setHeight(String(next.height))
    onPreview(next.width, next.height)
  }
  const finishScale = () => {
    if (!sliderBaseRef.current) return
    sliderBaseRef.current = null
    onCommit()
    setPercent(100)
  }
  const rotateTurn = (turns: 1 | 2 | 3) => {
    onCommit()
    onRotate(turns)
    setPercent(100)
  }
  const chooseFormat = (next: ExportFormat) => {
    setFormat(next)
    onFormat(next)
  }
  return (
    <div className="image-size-section">
      <div className="image-size-dims">
        <label className="image-size-dim">
          <span>宽</span>
          <input
            className="image-image-num"
            value={width}
            inputMode="numeric"
            aria-label="宽度"
            onFocus={startDimensionEdit}
            onChange={(event) => changeWidth(event.target.value)}
            onBlur={finishDimensionEdit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
        </label>
        <span className="image-size-times" aria-hidden="true">
          ×
        </span>
        <label className="image-size-dim">
          <span>高</span>
          <input
            className="image-image-num"
            value={height}
            inputMode="numeric"
            aria-label="高度"
            onFocus={startDimensionEdit}
            onChange={(event) => changeHeight(event.target.value)}
            onBlur={finishDimensionEdit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
          />
        </label>
        <em>px</em>
      </div>
      <div className="image-adjust-row image-size-percent">
        <span className="image-adjust-label">缩放</span>
        <input
          type="range"
          min={5}
          max={400}
          step={1}
          value={shownPercent}
          aria-label="缩放百分比"
          onChange={(event) => setScalePercent(Number(event.target.value))}
          onPointerUp={finishScale}
          onKeyUp={finishScale}
          onBlur={finishScale}
        />
        <em>{shownPercent}%</em>
      </div>
      <div className="image-size-presets">
        {[25, 50, 75, 100].map((preset) => (
          <button
            key={preset}
            type="button"
            className="image-crop-ratio"
            onClick={() => {
              sliderBaseRef.current = size
              setScalePercent(preset)
              sliderBaseRef.current = null
              onCommit()
              setPercent(100)
            }}
          >
            {preset}%
          </button>
        ))}
      </div>
      <div className="image-size-lock-row">
        <span className="image-adjust-label">比例</span>
        <label className="image-size-lock">
          <input
            type="checkbox"
            checked={lockAspect}
            onChange={(event) => changeLock(event.target.checked)}
          />
          锁定宽高比
        </label>
      </div>
      {!lockAspect && (
        <p className="image-adjust-hint">已解锁，可分别改宽高（拉伸变形）</p>
      )}
      <div className="image-size-turn">
        <span className="image-adjust-label">旋转</span>
        <div className="image-size-turn-options">
          {([
            { turns: 1 as const, label: '顺时针 90°' },
            { turns: 2 as const, label: '180°' },
            { turns: 3 as const, label: '逆时针 90°' },
          ]).map((option) => (
            <button
              key={option.turns}
              type="button"
              className="image-zoom-btn"
              onClick={() => rotateTurn(option.turns)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <div className="image-size-format">
        <span className="image-adjust-label">格式</span>
        <select
          className="image-image-select"
          value={format}
          aria-label="格式"
          onChange={(event) => chooseFormat(event.target.value as ExportFormat)}
        >
          {EXPORT_FORMATS.map((value) => (
            <option key={value} value={value}>
              {value.toUpperCase()}
            </option>
          ))}
        </select>
        {format === 'pdf' && <em>单页 PDF</em>}
      </div>
      <p className="image-adjust-hint">
        修改实时作用到整张画布（所有图层），可撤销；导出格式在导出时生效。当前{' '}
        {valid ? `${Math.round(widthNum)} × ${Math.round(heightNum)}` : '—'} px ·{' '}
        {format.toUpperCase()}
        {!lockAspect ? ' · 拉伸变形' : ''}。
      </p>
    </div>
  )
}
