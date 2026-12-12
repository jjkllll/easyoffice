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
  defaultOpen = true,
  children,
}: {
  title: string
  /** right-aligned control in the header, e.g. 清除全部 */
  action?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={`image-panel-section${open ? ' open' : ''}`}>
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
        </button>
        {action ? <span className="image-panel-section-action">{action}</span> : null}
      </div>
      {open ? <div className="image-panel-section-body">{children}</div> : null}
    </section>
  )
}
