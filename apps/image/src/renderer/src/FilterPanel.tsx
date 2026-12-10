import { useEffect, useRef } from 'react'
import { FILTER_PRESETS, applyFilter } from './filters'
import type { PixelImage } from './adjust'

/**
 * The filter page: one thumbnail per preset, rendered from the picture itself
 * (so "复古" looks like this photo, not like a stock sample), plus a strength
 * slider that blends back toward the unfiltered image.
 */
export function FilterPanel({
  thumbnail,
  preset,
  strength,
  onPreset,
  onStrength,
  onCommit,
  onReset,
}: {
  /** small copy of the current picture, used to draw the thumbnails */
  thumbnail: PixelImage | null
  preset: string
  strength: number
  onPreset: (id: string) => void
  onStrength: (value: number) => void
  onCommit: () => void
  onReset: () => void
}): React.JSX.Element {
  return (
    <div className="image-filters">
      <div className="image-adjust-head">
        <span>滤镜</span>
        <button type="button" className="image-adjust-reset" onClick={onReset}>
          无滤镜
        </button>
      </div>
      <div className="image-filter-grid">
        {FILTER_PRESETS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`image-filter-card${preset === entry.id ? ' on' : ''}`}
            onClick={() => onPreset(entry.id)}
          >
            <FilterThumb thumbnail={thumbnail} preset={entry.id} />
            <span>{entry.label}</span>
          </button>
        ))}
      </div>
      <label className="image-adjust-row">
        <span className="image-adjust-label">强度</span>
        <input
          type="range"
          min={0}
          max={100}
          value={strength}
          aria-label="滤镜强度"
          disabled={preset === 'original'}
          onChange={(event) => onStrength(Number(event.target.value))}
          onPointerUp={onCommit}
          onKeyUp={onCommit}
        />
        <em className={strength === 100 ? '' : 'zero'}>{strength}</em>
      </label>
      <p className="image-adjust-hint">
        滤镜叠加在调整之上；强度 0 等于不加。缩略图来自当前图片的缩略预览。
      </p>
    </div>
  )
}

/** one preset drawn into a tiny canvas; regenerated when the picture changes */
function FilterThumb({ thumbnail, preset }: { thumbnail: PixelImage | null; preset: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !thumbnail) return
    const pixels =
      preset === 'original'
        ? new Uint8ClampedArray(thumbnail.data)
        : applyFilter(thumbnail, preset, 100)
    canvas.width = thumbnail.width
    canvas.height = thumbnail.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(pixels), thumbnail.width, thumbnail.height),
      0,
      0,
    )
  }, [thumbnail, preset])
  return <canvas ref={ref} className="image-filter-thumb" />
}
