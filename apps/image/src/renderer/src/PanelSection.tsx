import { useState } from 'react'
import type { ReactNode } from 'react'

/**
 * One collapsible block of the 操作 panel. 裁剪 / 标记 / 文字 / 贴纸 all use it so
 * their headers line up: same height, same chevron slot, same title metrics, and
 * an optional action on the right (清除全部, 取消, …).
 */
export function PanelSection({
  title,
  action,
  active = false,
  defaultOpen = true,
  children,
}: {
  title: string
  /** right-aligned control in the header, e.g. 清除全部 */
  action?: ReactNode
  /**
   * This group is the one the canvas will act on. The three tool groups are
   * mutually exclusive, so exactly one of them shows this state.
   */
  active?: boolean
  defaultOpen?: boolean
  children: ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section
      className={`image-panel-section${open ? ' open' : ''}${active ? ' active' : ''}`}
      aria-current={active ? 'true' : undefined}
    >
      <div className="image-panel-section-head">
        <button
          type="button"
          className="image-panel-section-toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="image-panel-section-chevron" aria-hidden="true">
            ▸
          </span>
          <span className="image-panel-section-title">{title}</span>
          {active ? <span className="image-panel-section-active">使用中</span> : null}
        </button>
        {action ? <span className="image-panel-section-action">{action}</span> : null}
      </div>
      {open ? <div className="image-panel-section-body">{children}</div> : null}
    </section>
  )
}