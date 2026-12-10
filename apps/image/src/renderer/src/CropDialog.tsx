import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MIN_CROP_SIDE, applyRatio, clampCrop, type Rect, type Size } from './document'

/** Ratio presets; `null` means free. */
const RATIOS: Array<{ label: string; value: number | null }> = [
  { label: '自由', value: null },
  { label: '原图', value: 0 },
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '3:2', value: 3 / 2 },
  { label: '2:3', value: 2 / 3 },
]

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

/** Handle hit radius in display pixels. */
const HIT = 10

/**
 * Crop overlay drawn on the live preview. Drag outside the box to draw a new
 * one, drag inside to move, drag a corner or edge to resize; a ratio preset
 * keeps the box proportional while you drag.
 */
export function CropDialog({
  source,
  size,
  onCancel,
  onApply,
}: {
  /** the current document as a canvas, drawn into the preview */
  source: HTMLCanvasElement
  size: Size
  onCancel: () => void
  onApply: (rect: Rect) => void
}): React.JSX.Element {
  const [rect, setRect] = useState<Rect>({ x: 0, y: 0, width: size.width, height: size.height })
  const [ratio, setRatio] = useState<number | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const dragRef = useRef<{ handle: Handle; startRect: Rect; startX: number; startY: number } | null>(null)

  const display = useMemo(() => {
    const maxW = 720
    const maxH = 480
    const scale = Math.min(1, maxW / size.width, maxH / size.height)
    return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), scale }
  }, [size])

  // Paint the preview once per dialog / size change.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.width = display.width
    canvas.height = display.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, display.width, display.height)
  }, [source, display])

  const toDoc = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current
      if (!canvas) return { x: 0, y: 0 }
      const box = canvas.getBoundingClientRect()
      return {
        x: ((clientX - box.left) / box.width) * size.width,
        y: ((clientY - box.top) / box.height) * size.height,
      }
    },
    [size],
  )

  const pickHandle = useCallback(
    (x: number, y: number): Handle | null => {
      const near = (value: number, target: number): boolean => Math.abs(value - target) <= HIT / display.scale
      const left = rect.x
      const right = rect.x + rect.width
      const top = rect.y
      const bottom = rect.y + rect.height
      const onLeft = near(x, left)
      const onRight = near(x, right)
      const onTop = near(y, top)
      const onBottom = near(y, bottom)
      if (onLeft && onTop) return 'nw'
      if (onRight && onTop) return 'ne'
      if (onLeft && onBottom) return 'sw'
      if (onRight && onBottom) return 'se'
      if (onLeft) return 'w'
      if (onRight) return 'e'
      if (onTop) return 'n'
      if (onBottom) return 's'
      if (x > left && x < right && y > top && y < bottom) return 'move'
      return null
    },
    [rect, display.scale],
  )

  const resize = (handle: Handle, start: Rect, dx: number, dy: number): Rect => {
    let { x, y, width, height } = start
    if (handle === 'move') {
      return clampCrop(size, { x: x + dx, y: y + dy, width, height })
    }
    let left = x
    let top = y
    let right = x + width
    let bottom = y + height
    if (handle.includes('w')) left = Math.min(right - MIN_CROP_SIDE, left + dx)
    if (handle.includes('e')) right = Math.max(left + MIN_CROP_SIDE, right + dx)
    if (handle.includes('n')) top = Math.min(bottom - MIN_CROP_SIDE, top + dy)
    if (handle.includes('s')) bottom = Math.max(top + MIN_CROP_SIDE, bottom + dy)
    let next: Rect = { x: left, y: top, width: right - left, height: bottom - top }
    if (ratio) {
      // keep the ratio around the anchor corner opposite the dragged handle
      const targetHeight = next.width / ratio
      if (handle.includes('n')) next = { ...next, y: bottom - targetHeight, height: targetHeight }
      else next = { ...next, height: targetHeight }
    }
    return clampCrop(size, next)
  }

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = toDoc(event.clientX, event.clientY)
    const handle = pickHandle(point.x, point.y)
    if (handle) {
      dragRef.current = { handle, startRect: rect, startX: point.x, startY: point.y }
      return
    }
    // outside the box: start a new crop from this point
    const start = clampCrop(size, { x: point.x, y: point.y, width: MIN_CROP_SIDE, height: MIN_CROP_SIDE })
    setRect(start)
    dragRef.current = { handle: 'se', startRect: start, startX: point.x, startY: point.y }
  }

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current
    const point = toDoc(event.clientX, event.clientY)
    if (!drag) {
      const handle = pickHandle(point.x, point.y)
      event.currentTarget.style.cursor =
        handle === 'move'
          ? 'move'
          : handle
            ? `${handle.includes('n') ? 'n' : handle.includes('s') ? 's' : ''}${handle.includes('w') ? 'w' : handle.includes('e') ? 'e' : ''}-resize`
            : 'crosshair'
      return
    }
    setRect(resize(drag.handle, drag.startRect, point.x - drag.startX, point.y - drag.startY))
  }

  const onPointerUp = (): void => {
    dragRef.current = null
  }

  const setPreset = (value: number | null): void => {
    const resolved = value === 0 ? size.width / size.height : value
    setRatio(resolved)
    setRect((current) => applyRatio(current, resolved, size))
  }

  // Arrow keys nudge the whole box; Shift nudges by 10 px.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const step = event.shiftKey ? 10 : 1
      const map: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      }
      const delta = map[event.key]
      if (!delta) return
      event.preventDefault()
      setRect((current) => clampCrop(size, { ...current, x: current.x + delta[0], y: current.y + delta[1] }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [size])

  const box = {
    left: `${(rect.x / size.width) * 100}%`,
    top: `${(rect.y / size.height) * 100}%`,
    width: `${(rect.width / size.width) * 100}%`,
    height: `${(rect.height / size.height) * 100}%`,
  }

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onCancel}>
      <div
        className="image-dialog image-crop-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="裁剪"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>裁剪</h2>
        <div className="image-crop-stage" style={{ width: display.width, height: display.height }}>
          <canvas
            ref={canvasRef}
            className="image-crop-preview"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          <div className="image-crop-box" style={box} aria-hidden="true" />
        </div>

        <div className="image-crop-ratios">
          {RATIOS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className={`image-crop-ratio${ratio === (preset.value === 0 ? size.width / size.height : preset.value) ? ' on' : ''}`}
              onClick={() => setPreset(preset.value)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <p className="image-dialog-hint">
          选区：{Math.round(rect.width)} × {Math.round(rect.height)} px（拖动边框调整，方向键微调）
        </p>

        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="image-dialog-btn"
            onClick={() => setRect({ x: 0, y: 0, width: size.width, height: size.height })}
          >
            全选
          </button>
          <button type="button" className="image-dialog-btn primary" onClick={() => onApply(rect)}>
            应用裁剪
          </button>
        </div>
      </div>
    </div>
  )
}
