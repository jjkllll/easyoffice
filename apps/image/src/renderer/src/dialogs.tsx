import { useEffect, useMemo, useState } from 'react'
import { formatBytes, fitLongEdge, type Size } from './document'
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
          <em>KB（JPEG / WebP 时自动调质量）</em>
        </label>

        <p className="image-dialog-hint">
          输出：{outputSize.width} × {outputSize.height} ·{' '}
          {estimate ? formatBytes(estimate.bytes) : '估算中…'}
          {estimate?.over ? '（仍超过目标，建议降低长边）' : ''}
        </p>

        {isLossy(format) && (
          <p className="image-dialog-hint">PNG 的透明区域会填充为白色（JPEG / WebP 无透明通道）。</p>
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
          <input value={width} inputMode="numeric" onChange={(event) => setWidth(event.target.value)} />
          <span>高度</span>
          <input value={height} inputMode="numeric" onChange={(event) => setHeight(event.target.value)} />
          <em>px</em>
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
