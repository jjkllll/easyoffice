/**
 * 去背景的内容：本色抠图（取色 + 容差）与本地 AI 去背景。抽成独立组件，
 * 因为它现在住在「操作」页里，与裁剪/标记/文字/贴纸同一级、同一套外壳。
 */
import { useState } from 'react'
import type { ModelId, ModelSpec } from '../../shared/ai-model'

export function CutoutSection({
  onCutoutColor,
  onPick,
  pickedColor,
  picking,
  models,
  modelId,
  modelStates,
  modelProgress,
  aiBusy,
  aiElapsed,
  onAiCancel,
  onModelPick,
  onModelDownload,
  onModelDelete,
  onAiCutout,
}: {
  /** remove the picked colour at this tolerance */
  onCutoutColor: (tolerance: number) => void
  /** arm the eyedropper */
  onPick: () => void
  pickedColor: [number, number, number] | null
  picking: boolean
  /** the weights this build knows about */
  models: readonly ModelSpec[]
  modelId: ModelId
  /** presence on disk per model id */
  modelStates: Record<string, { downloaded: boolean; size: string; bundled?: boolean }>
  /** live download progress, null when idle */
  modelProgress: { received: number; total: number } | null
  aiBusy: boolean
  /** seconds since the run started: a minute-long CPU pass must show it is alive */
  aiElapsed: number
  onAiCancel: () => void
  onModelPick: (id: ModelId) => void
  onModelDownload: () => void
  onModelDelete: () => void
  onAiCutout: () => void
}): React.JSX.Element {
  const [tolerance, setTolerance] = useState(30)
  /** the model the buttons act on */
  const selected = modelStates[modelId]
  return (
    <>
      <h3>去背景</h3>
      {/* the colour the tolerance is measured from: its own box, then the
            eyedropper that fills it, then the slider and the cutout button */}
      <label className="image-adjust-row image-cutout-colour-row">
        <span className="image-adjust-label">颜色</span>
        <span
          className={`image-cutout-colour${pickedColor ? '' : ' empty'}`}
          style={pickedColor ? { background: `rgb(${pickedColor.join(' ')})` } : undefined}
          aria-label="取色颜色"
          title={pickedColor ? `rgb(${pickedColor.join(', ')})` : '还没有取色'}
        />
        <button
          type="button"
          className={`image-dialog-btn${picking ? ' primary' : ''}`}
          aria-label="取色"
          title="在图片上点一下取色"
          onClick={onPick}
        >
          {picking ? '取色中…' : '取色'}
        </button>
      </label>
      <label className="image-adjust-row">
        <span className="image-adjust-label">容差</span>
        <input
          type="range"
          min={1}
          max={100}
          value={tolerance}
          aria-label="去背景容差"
          onChange={(event) => setTolerance(Number(event.target.value))}
        />
        <em>{tolerance}</em>
      </label>
      <button
        type="button"
        className="image-dialog-btn primary"
        disabled={!pickedColor || picking}
        onClick={() => onCutoutColor(tolerance)}
      >
        抠图
      </button>
      <p className="image-adjust-hint">
        先点「取色」，再在图片上点要去掉的颜色，色框会显示取到的颜色；调容差后点「抠图」，与
        这个颜色接近、且与边缘连通的区域会变透明。导出 PNG 保留透明。
      </p>

      <div className="image-ai-cutout">
        <div className="image-adjust-head">
          <span>AI 去背景</span>
          <span className="image-image-size">
            {selected?.downloaded
              ? selected.bundled
                ? `内置 ${selected.size}`
                : `已下载 ${selected.size}`
              : '未下载'}
          </span>
        </div>
        {/* two weights: the light one runs anywhere, the big one is sharper */}
        <div className="image-ai-models">
          {models.map((model) => (
            <button
              key={model.id}
              type="button"
              className={`image-ai-model${model.id === modelId ? ' on' : ''}`}
              aria-pressed={model.id === modelId}
              disabled={aiBusy}
              onClick={() => onModelPick(model.id)}
              title={model.note}
            >
              <strong>{model.label}</strong>
              <small>
                {modelStates[model.id]?.bundled
                  ? '内置'
                  : modelStates[model.id]?.downloaded
                    ? '已下载'
                    : model.note}
              </small>
            </button>
          ))}
        </div>
        {modelProgress ? (
          <div className="image-model-progress">
            <span
              className="image-model-progress-bar"
              style={{
                width: `${
                  modelProgress.total > 0
                    ? Math.min(
                        100,
                        Math.round((modelProgress.received / modelProgress.total) * 100),
                      )
                    : 0
                }%`,
              }}
            />
            <em>
              {modelProgress.total > 0
                ? `${Math.min(100, Math.round((modelProgress.received / modelProgress.total) * 100))}%`
                : '连接中…'}
            </em>
          </div>
        ) : null}
        <div className="image-cutout-methods">
          {selected?.downloaded ? (
            <>
              <button
                type="button"
                className="image-dialog-btn primary"
                disabled={aiBusy}
                onClick={onAiCutout}
              >
                {aiBusy ? `识别中… ${aiElapsed}s` : 'AI 去背景'}
              </button>
              {aiBusy && (
                <button type="button" className="image-dialog-btn" onClick={onAiCancel}>
                  取消
                </button>
              )}
              {!selected.bundled && (
                <button type="button" className="image-dialog-btn" onClick={onModelDelete}>
                  删除模型
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="image-dialog-btn"
              disabled={modelProgress !== null}
              onClick={onModelDownload}
            >
              {modelProgress ? '下载中…' : '下载模型（约 4.4 MB）'}
            </button>
          )}
        </div>
        <p className="image-adjust-hint">
          本地运行，图片不上传。内置模型可直接使用；同模型也可在下载后离线使用，12 MP
          的图大约需要几秒。
        </p>
      </div>
    </>
  )
}
