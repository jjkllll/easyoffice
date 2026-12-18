import { Fragment, useEffect, useMemo, useState } from 'react'
import type { ExifSummary } from './exif'
import { exifRows } from './exif'
import { formatBytes, fitLongEdge, type Size } from './document'
import {
  DEFAULT_DPI,
  LENGTH_UNITS,
  fromPixels,
  presetsFor,
  resolveCanvasSize,
  type LengthUnit,
} from './units'
import {
  EXPORT_FORMATS,
  defaultQuality,
  encodeCanvas,
  encodeToTargetSize,
  isLossy,
  type ExportFormat,
} from './export'

export interface ExportChoice {
  format: ExportFormat
  quality: number
  maxSide: number | undefined
  targetBytes: number | undefined
  background: string
}

/**
 * The export dialog: format, quality, a long-edge cap and an optional size
 * budget. The estimated size updates as you change anything, so "will this fit
 * in a mail attachment" is answered before saving.
 */
export function ExportDialog({
  canvas,
  size,
  initial,
  onCancel,
  onExport,
}: {
  canvas: HTMLCanvasElement
  size: Size
  initial: ExportChoice
  onCancel: () => void
  onExport: (choice: ExportChoice, blob: Blob) => void
}): React.JSX.Element {
  const [format, setFormat] = useState<ExportFormat>(initial.format)
  const [quality, setQuality] = useState(initial.quality)
  const [maxSideText, setMaxSideText] = useState(initial.maxSide ? String(initial.maxSide) : '')
  const [targetText, setTargetText] = useState(
    initial.targetBytes ? String(Math.round(initial.targetBytes / 1024)) : '',
  )
  const [estimate, setEstimate] = useState<{ bytes: number; over: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const maxSide = maxSideText.trim() ? Math.max(16, Math.round(Number(maxSideText))) : undefined
  const targetBytes = targetText.trim() ? Math.round(Number(targetText) * 1024) : undefined
  const outputSize = useMemo(
    () => (maxSide ? fitLongEdge(size, maxSide) : size),
    [maxSide, size],
  )

  // Re-estimate whenever an input changes; a stale estimate is worse than none.
  useEffect(() => {
    let cancelled = false
    const handle = setTimeout(() => {
      void (async () => {
        try {
          const blob =
            targetBytes && format !== 'png'
              ? (await encodeToTargetSize(canvas, { format, quality, maxSide }, targetBytes)).blob
              : await encodeCanvas(canvas, { format, quality, maxSide })
          if (!cancelled) {
            setEstimate({ bytes: blob.size, over: targetBytes ? blob.size > targetBytes : false })
          }
        } catch {
          if (!cancelled) setEstimate(null)
        }
      })()
    }, 180)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [canvas, format, quality, maxSide, targetBytes])

  const runExport = async (): Promise<void> => {
    setBusy(true)
    try {
      const choice: ExportChoice = { format, quality, maxSide, targetBytes, background: '#ffffff' }
      const blob =
        targetBytes && format !== 'png'
          ? (await encodeToTargetSize(canvas, { format, quality, maxSide }, targetBytes)).blob
          : await encodeCanvas(canvas, { format, quality, maxSide })
      onExport(choice, blob)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导出图片"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>导出图片</h2>

        <label className="image-dialog-row">
          <span>格式</span>
          <select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat)}>
            {EXPORT_FORMATS.map((value) => (
              <option key={value} value={value}>
                {value.toUpperCase()}
              </option>
            ))}
          </select>
        </label>

        {!isLossy(format) || format === 'png' ? null : (
          <label className="image-dialog-row">
            <span>质量</span>
            <input
              type="range"
              min={10}
              max={100}
              value={Math.round(quality * 100)}
              onChange={(event) => setQuality(Number(event.target.value) / 100)}
            />
            <em>{Math.round(quality * 100)}</em>
          </label>
        )}

        <label className="image-dialog-row">
          <span>长边不超过</span>
          <input
            value={maxSideText}
            inputMode="numeric"
            placeholder="不限制"
            onChange={(event) => setMaxSideText(event.target.value)}
          />
          <em>px</em>
        </label>

        <label className="image-dialog-row">
          <span>目标体积</span>
          <input
            value={targetText}
            inputMode="numeric"
            placeholder="不限制"
            onChange={(event) => setTargetText(event.target.value)}
          />
          <em>KB（JPEG / WebP / PDF 时自动调质量）</em>
        </label>

        <p className="image-dialog-hint">
          输出：{outputSize.width} × {outputSize.height} ·{' '}
          {estimate ? formatBytes(estimate.bytes) : '估算中…'}
          {estimate?.over ? '（仍超过目标，建议降低长边）' : ''}
        </p>

        {isLossy(format) && (
          <p className="image-dialog-hint">PNG 的透明区域会填充为白色（JPEG / WebP / PDF 无透明通道）。</p>
        )}
        {format === 'pdf' && (
          <p className="image-dialog-hint">PDF 为单页文件，页面按 96 DPI 适配图像（1 px = 0.75 pt）。</p>
        )}

        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="image-dialog-btn primary"
            disabled={busy}
            onClick={() => void runExport()}
          >
            {busy ? '导出中…' : '保存…'}
          </button>
        </div>
      </div>
    </div>
  )
}



/** 文件属性：原来「信息」页的内容（尺寸/文件/EXIF），从「文件 → 属性…」打开。 */
export function PropertiesDialog({
  name,
  size,
  originalSize,
  docSize,
  exif,
  onClose,
}: {
  name: string | null
  size: number | null
  originalSize: Size
  docSize: Size
  exif: ExifSummary | null
  onClose: () => void
}): React.JSX.Element {
  const format = name?.split('.').pop()?.toUpperCase() ?? '—'
  const isJpeg = Boolean(name && /\.jpe?g$/i.test(name))
  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="属性"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>属性</h2>
        <dl className="image-info">
          <dt>文件</dt>
          <dd>{name ?? '未命名（新建画布）'}</dd>
          <dt>尺寸</dt>
          <dd>
            {docSize.width} × {docSize.height}
          </dd>
          <dt>原始</dt>
          <dd>
            {originalSize.width} × {originalSize.height}
          </dd>
          <dt>大小</dt>
          <dd>{size === null ? '—' : formatBytes(size)}</dd>
          <dt>格式</dt>
          <dd>{format}</dd>
          {exif ? (
            exifRows(exif).map(([label, value]) => (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))
          ) : (
            <>
              <dt>拍摄信息</dt>
              <dd>{isJpeg ? '文件里没有 EXIF' : '仅 JPEG 携带 EXIF'}</dd>
            </>
          )}
        </dl>
        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

/** 新建画布：尺寸按所选单位填写，换算成像素后建一张空白画布。 */
export function NewCanvasDialog({
  onCancel,
  onApply,
}: {
  onCancel: () => void
  onApply: (size: Size, dpi: number, background: string) => void
}): React.JSX.Element {
  const [unit, setUnit] = useState<LengthUnit>('px')
  const [dpi, setDpi] = useState(String(DEFAULT_DPI))
  const [width, setWidth] = useState('1920')
  const [height, setHeight] = useState('1080')
  const [background, setBackground] = useState('')
  /** which preset chip is the current size, so it can show as chosen */
  const [presetLabel, setPresetLabel] = useState<string | null>('1920 × 1080')
  const dpiValue = Number(dpi)
  const resolved = resolveCanvasSize({
    width: Number(width),
    height: Number(height),
    unit,
    dpi: Number.isFinite(dpiValue) && dpiValue > 0 ? dpiValue : DEFAULT_DPI,
  })
  /** switching units keeps the pixel size: the numbers are rewritten, not reinterpreted */
  const switchUnit = (next: LengthUnit) => {
    if (resolved.ok) {
      const pxWidth = resolved.width
      const pxHeight = resolved.height
      const d = Number(dpi) > 0 ? Number(dpi) : DEFAULT_DPI
      setWidth(String(fromPixels(pxWidth, next, d)))
      setHeight(String(fromPixels(pxHeight, next, d)))
    }
    setUnit(next)
    // the old unit's presets no longer describe this size
    setPresetLabel(null)
  }
  const presets = presetsFor(unit)
  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="新建画布"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>新建画布</h2>
        <div className="image-dialog-row">
          <span>宽度</span>
          <input
            value={width}
            inputMode="decimal"
            aria-label="宽度"
            onChange={(event) => {
              setWidth(event.target.value)
              setPresetLabel(null)
            }}
          />
          <span>高度</span>
          <input
            value={height}
            inputMode="decimal"
            aria-label="高度"
            onChange={(event) => {
              setHeight(event.target.value)
              setPresetLabel(null)
            }}
          />
        </div>
        <div className="image-dialog-row">
          <span>单位</span>
          <select
            value={unit}
            aria-label="单位"
            onChange={(event) => switchUnit(event.target.value as LengthUnit)}
          >
            {LENGTH_UNITS.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </select>
          <span>分辨率</span>
          <input
            value={dpi}
            inputMode="numeric"
            aria-label="分辨率"
            onChange={(event) => setDpi(event.target.value)}
          />
          <span>DPI</span>
        </div>
        {presets.length > 0 && (
          <div className="image-dialog-row image-dialog-presets">
            <span>常用</span>
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`image-zoom-btn${presetLabel === preset.label ? ' on' : ''}`}
                aria-pressed={presetLabel === preset.label}
                onClick={() => {
                  setWidth(String(preset.width))
                  setHeight(String(preset.height))
                  setPresetLabel(preset.label)
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}
        <div className="image-dialog-row">
          <span>背景</span>
          <button
            type="button"
            className={`image-zoom-btn${background === '' ? ' on' : ''}`}
            onClick={() => setBackground('')}
          >
            透明
          </button>
          <button
            type="button"
            className={`image-zoom-btn${background === '#ffffff' ? ' on' : ''}`}
            onClick={() => setBackground('#ffffff')}
          >
            白色
          </button>
          <input
            type="color"
            aria-label="背景色"
            value={background || '#ffffff'}
            onChange={(event) => setBackground(event.target.value)}
          />
        </div>
        <p className="image-dialog-hint">
          {resolved.ok
            ? `${resolved.width} × ${resolved.height} 像素`
            : resolved.error}
        </p>
        <div className="image-dialog-actions">
          <button type="button" className="image-zoom-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="image-dialog-primary"
            disabled={!resolved.ok}
            onClick={() => {
              if (!resolved.ok) return
              onApply(
                { width: resolved.width, height: resolved.height },
                Number(dpi) > 0 ? Number(dpi) : DEFAULT_DPI,
                background,
              )
            }}
          >
            新建
          </button>
        </div>
      </div>
    </div>
  )
}

/** 图片大小 / 裁剪 共用的数值对话框。 */
export function SizeDialog({
  title,
  size,
  onCancel,
  onApply,
}: {
  title: string
  size: Size
  onCancel: () => void
  onApply: (size: Size) => void
}): React.JSX.Element {
  const [width, setWidth] = useState(String(size.width))
  const [height, setHeight] = useState(String(size.height))
  const valid = Number(width) > 0 && Number(height) > 0
  /**
   * The same edit as a percentage of the current size. A slider is how people
   * actually shrink a photo ("80%"), while the two boxes stay for exact pixels;
   * either one drives the other.
   */
  const percent = Math.round((Number(width) / Math.max(1, size.width)) * 100)
  const setPercent = (value: number) => {
    const ratio = value / 100
    setWidth(String(Math.max(1, Math.round(size.width * ratio))))
    setHeight(String(Math.max(1, Math.round(size.height * ratio))))
  }
  /** keep the aspect ratio: typing one side fills the other */
  const setSide = (side: 'width' | 'height', raw: string) => {
    if (side === 'width') setWidth(raw)
    else setHeight(raw)
    const value = Number(raw)
    if (!(value > 0)) return
    if (side === 'width') {
      setHeight(String(Math.max(1, Math.round((value * size.height) / Math.max(1, size.width)))))
    } else {
      setWidth(String(Math.max(1, Math.round((value * size.width) / Math.max(1, size.height)))))
    }
  }
  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>{title}</h2>
        <div className="image-dialog-row">
          <span>宽度</span>
          <input
            value={width}
            inputMode="numeric"
            aria-label="宽度"
            onChange={(event) => setSide('width', event.target.value)}
          />
          <span>高度</span>
          <input
            value={height}
            inputMode="numeric"
            aria-label="高度"
            onChange={(event) => setSide('height', event.target.value)}
          />
          <em>px</em>
        </div>
        <div className="image-dialog-row image-size-percent">
          <span>百分比</span>
          <input
            type="range"
            min={5}
            max={200}
            step={1}
            value={Number.isFinite(percent) ? Math.min(200, Math.max(5, percent)) : 100}
            aria-label="缩放百分比"
            onChange={(event) => setPercent(Number(event.target.value))}
          />
          <em>{Number.isFinite(percent) ? percent : 100}%</em>
          {[25, 50, 75, 100].map((preset) => (
            <button
              key={preset}
              type="button"
              className="image-crop-ratio"
              onClick={() => setPercent(preset)}
            >
              {preset}%
            </button>
          ))}
        </div>
        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="image-dialog-btn primary"
            disabled={!valid}
            onClick={() => onApply({ width: Math.round(Number(width)), height: Math.round(Number(height)) })}
          >
            确定
          </button>
        </div>
      </div>
    </div>
  )
}
