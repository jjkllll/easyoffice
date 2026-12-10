import { useCallback, useState } from 'react'
import { convertFile } from './batch'
import { EXPORT_FORMATS, defaultQuality, type ExportFormat } from './export'

/**
 * Batch: pick any number of pictures, one set of output rules, one folder.
 * Files are converted one at a time (a whole album at once would hold every
 * bitmap in memory); the dialog reports progress and can stop after the one in
 * flight.
 */
export function BatchDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [files, setFiles] = useState<string[]>([])
  const [outDir, setOutDir] = useState<string | null>(null)
  const [format, setFormat] = useState<ExportFormat>('jpeg')
  const [quality, setQuality] = useState(defaultQuality('jpeg'))
  const [maxSide, setMaxSide] = useState('1920')
  const [done, setDone] = useState(0)
  const [running, setRunning] = useState(false)
  const [failures, setFailures] = useState<string[]>([])
  const cancelled = useState({ stop: false })[0]

  const pickFiles = useCallback(async () => {
    const picked = await window.imageApi.batchPick()
    if (picked.length > 0) {
      setFiles(picked)
      setDone(0)
      setFailures([])
    }
  }, [])

  const pickDir = useCallback(async () => {
    const dir = await window.imageApi.batchDir()
    if (dir) setOutDir(dir)
  }, [])

  const run = useCallback(async () => {
    if (!outDir || files.length === 0) return
    cancelled.stop = false
    setRunning(true)
    setDone(0)
    const failed: string[] = []
    const side = maxSide.trim() ? Math.max(16, Math.round(Number(maxSide))) : undefined
    for (const path of files) {
      if (cancelled.stop) break
      try {
        await convertFile({ path, outDir, format, quality, maxSide: side })
      } catch (error) {
        failed.push(`${path.split(/[\\/]/).pop()}: ${String(error).slice(0, 80)}`)
      }
      setDone((count) => count + 1)
    }
    setFailures(failed)
    setRunning(false)
  }, [cancelled, files, format, maxSide, outDir, quality])

  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={running ? undefined : onClose}>
      <div
        className="image-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="批量处理"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>批量处理</h2>

        <label className="image-dialog-row">
          <span>图片</span>
          <button
            type="button"
            className="image-dialog-btn"
            aria-label="选择图片文件"
            disabled={running}
            onClick={() => void pickFiles()}
          >
            选择…
          </button>
          <em>{files.length === 0 ? '还没有选择' : `${files.length} 张`}</em>
        </label>

        <label className="image-dialog-row">
          <span>输出到</span>
          <button
            type="button"
            className="image-dialog-btn"
            aria-label="选择输出文件夹"
            disabled={running}
            onClick={() => void pickDir()}
          >
            选择文件夹…
          </button>
          <em title={outDir ?? ''}>{outDir ? outDir.slice(-28) : '未选择'}</em>
        </label>

        <label className="image-dialog-row">
          <span>格式</span>
          <select
            value={format}
            disabled={running}
            onChange={(event) => setFormat(event.target.value as ExportFormat)}
          >
            {EXPORT_FORMATS.map((value) => (
              <option key={value} value={value}>
                {value.toUpperCase()}
              </option>
            ))}
          </select>
        </label>

        {format !== 'png' && (
          <label className="image-dialog-row">
            <span>质量</span>
            <input
              type="range"
              min={10}
              max={100}
              value={Math.round(quality * 100)}
              disabled={running}
              aria-label="批量质量"
              onChange={(event) => setQuality(Number(event.target.value) / 100)}
            />
            <em>{Math.round(quality * 100)}</em>
          </label>
        )}

        <label className="image-dialog-row">
          <span>长边不超过</span>
          <input
            value={maxSide}
            inputMode="numeric"
            placeholder="不限制"
            disabled={running}
            aria-label="批量长边"
            onChange={(event) => setMaxSide(event.target.value)}
          />
          <em>px</em>
        </label>

        {running && (
          <p className="image-dialog-hint" aria-live="polite">
            正在处理 {done} / {files.length}…
          </p>
        )}
        {!running && done > 0 && (
          <p className="image-dialog-hint">
            完成 {done} 张{failures.length > 0 ? `，失败 ${failures.length} 张` : ''}
            {failures.length > 0 ? `：${failures[0]}` : ''}
          </p>
        )}

        <div className="image-dialog-actions">
          {running ? (
            <button
              type="button"
              className="image-dialog-btn"
              onClick={() => {
                cancelled.stop = true
              }}
            >
              停止
            </button>
          ) : (
            <button type="button" className="image-dialog-btn" onClick={onClose}>
              关闭
            </button>
          )}
          <button
            type="button"
            className="image-dialog-btn primary"
            disabled={running || files.length === 0 || !outDir}
            onClick={() => void run()}
          >
            {running ? '处理中…' : '开始处理'}
          </button>
        </div>
      </div>
    </div>
  )
}
