import { ADJUST_CONTROLS, isNeutral, NEUTRAL, type AdjustParams } from './adjust'

/**
 * The adjustments panel: one row per control, a slider plus its value. Dragging
 * updates the document live (the renderer recomputes), releasing it settles one
 * history step.
 */
export function AdjustPanel({
  params,
  onChange,
  onCommit,
  onReset,
  onAutoEnhance,
}: {
  params: AdjustParams
  onChange: (params: AdjustParams) => void
  onCommit: () => void
  onReset: () => void
  /** one-tap enhance: fills the sliders in rather than hiding what it did */
  onAutoEnhance: () => void
}): React.JSX.Element {
  const neutral = isNeutral(params)
  return (
    <div className="image-adjust">
      <div className="image-adjust-head">
        <span>调整</span>
        <span className="image-adjust-head-actions">
          <button type="button" className="image-adjust-reset" onClick={onAutoEnhance}>
            自动增强
          </button>
          <button type="button" className="image-adjust-reset" disabled={neutral} onClick={onReset}>
            全部重置
          </button>
        </span>
      </div>
      {ADJUST_CONTROLS.map((control) => {
        const value = params[control.key]
        const min = control.min ?? -100
        const max = control.max ?? 100
        return (
          <label key={control.key} className="image-adjust-row" title={control.hint ?? control.label}>
            <span className="image-adjust-label">{control.label}</span>
            <input
              type="range"
              min={min}
              max={max}
              value={value}
              aria-label={control.label}
              onChange={(event) =>
                onChange({ ...params, [control.key]: Number(event.target.value) })
              }
              onPointerUp={onCommit}
              onKeyUp={onCommit}
              onDoubleClick={() => {
                onChange({ ...params, [control.key]: 0 })
                onCommit()
              }}
            />
            <em className={value === 0 ? 'zero' : ''} onClick={() => {
              onChange({ ...params, [control.key]: 0 })
              onCommit()
            }}>
              {value > 0 ? `+${value}` : value}
            </em>
          </label>
        )
      })}
      <p className="image-adjust-hint">
        双击滑杆或点数值归零；按住 \ 键（或「按住对比」）看原图。
        {!neutral && ' 撤销会整体清除调整。'}
      </p>
    </div>
  )
}

export { NEUTRAL }
