import { useCallback, useRef, useState } from 'react'
import { drawStroke, type MarkPoint, type Stroke } from './mark'
import { placeSignature, trimBounds } from './signature'

const PAD_WIDTH = 560
const PAD_HEIGHT = 200

/**
 * The signature pad: draw on a blank strip, then either stamp it onto the
 * picture (as vector strokes, so it stays undoable and re-placeable) or save it
 * as a transparent PNG of its own.
 */
export function SignatureDialog({
  onClose,
  onInsert,
}: {
  onClose: () => void
  /** strokes in pad coordinates, plus their ink box */
  onInsert: (strokes: Stroke[], box: { x: number; y: number; width: number; height: number }) => void
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const draft = useRef<Stroke | null>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [penWidth, setPenWidth] = useState(3)
  const [status, setStatus] = useState('')

  const point = useCallback((event: React.PointerEvent<HTMLCanvasElement>): MarkPoint => {
    const canvas = event.currentTarget
    const box = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - box.left) / box.width) * canvas.width,
      y: ((event.clientY - box.top) / box.height) * canvas.height,
    }
  }, [])

  const repaint = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (const stroke of strokes) drawStroke(ctx, stroke)
    if (draft.current) drawStroke(ctx, draft.current)
  }, [strokes])

  // paint whenever the committed strokes change (the draft paints itself)
  useState(() => {
    requestAnimationFrame(repaint)
    return 0
  })

  const onDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId)
    draft.current = {
      tool: 'paint',
      shape: 'free',
      paint: 'color',
      color: '#111111',
      size: penWidth,
      opacity: 1,
      points: [point(event)],
    }
    repaint()
  }

  const onMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!draft.current) return
    draft.current = { ...draft.current, points: [...draft.current.points, point(event)] }
    repaint()
  }

  const onUp = (): void => {
    const stroke = draft.current
    draft.current = null
    if (!stroke) return
    setStrokes((list) => {
      const next = [...list, stroke]
      requestAnimationFrame(() => {
        const canvas = canvasRef.current
        const ctx = canvas?.getContext('2d')
        if (!ctx || !canvas) return
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        for (const item of next) drawStroke(ctx, item)
      })
      return next
    })
  }

  const inkBox = useCallback(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return null
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    return trimBounds({ data: image.data, width: image.width, height: image.height })
  }, [])

  const insert = (): void => {
    const box = inkBox()
    if (!box) {
      setStatus('先在白板上签个名')
      return
    }
    onInsert(strokes, box)
    onClose()
  }

  const savePng = async (): Promise<void> => {
    const box = inkBox()
    if (!box) {
      setStatus('先在白板上签个名')
      return
    }
    const canvas = canvasRef.current
    if (!canvas) return
    const cropped = document.createElement('canvas')
    cropped.width = box.width
    cropped.height = box.height
    cropped.getContext('2d')?.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height)
    const blob = await new Promise<Blob | null>((resolve) => cropped.toBlob(resolve, 'image/png'))
    if (!blob) return
    const saved = await window.imageApi.save({
      data: new Uint8Array(await blob.arrayBuffer()),
      format: 'png',
      name: 'signature.png',
    })
    if (saved) setStatus(`已保存（${(saved.size / 1024).toFixed(1)} KB）`)
  }

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="image-dialog image-signature"
        role="dialog"
        aria-modal="true"
        aria-label="签名"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>签名</h2>
        <canvas
          ref={canvasRef}
          className="image-signature-pad"
          width={PAD_WIDTH}
          height={PAD_HEIGHT}
          aria-label="签名板"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
        <div className="image-signature-tools">
          <label className="image-adjust-row">
            <span className="image-adjust-label">笔宽</span>
            <input
              type="range"
              min={1}
              max={10}
              value={penWidth}
              aria-label="签名笔宽"
              onChange={(event) => setPenWidth(Number(event.target.value))}
            />
            <em>{penWidth}</em>
          </label>
          <button
            type="button"
            className="image-dialog-btn"
            onClick={() => {
              setStrokes((list) => list.slice(0, -1))
              requestAnimationFrame(() => {
                const canvas = canvasRef.current
                const ctx = canvas?.getContext('2d')
                if (!canvas || !ctx) return
                ctx.clearRect(0, 0, canvas.width, canvas.height)
                for (const stroke of strokes.slice(0, -1)) drawStroke(ctx, stroke)
              })
            }}
          >
            撤销一笔
          </button>
          <button
            type="button"
            className="image-dialog-btn"
            onClick={() => {
              setStrokes([])
              const canvas = canvasRef.current
              canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
            }}
          >
            清空
          </button>
          <button type="button" className="image-dialog-btn" onClick={() => void savePng()}>
            存为 PNG
          </button>
        </div>
        {status && <p className="image-dialog-hint">{status}</p>}
        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="image-dialog-btn primary" onClick={insert}>
            放到图片上
          </button>
        </div>
      </div>
    </div>
  )
}
