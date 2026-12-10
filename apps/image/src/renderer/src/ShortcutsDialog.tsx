/**
 * The keyboard cheatsheet. Its content is the list of keys the editor actually
 * handles — kept next to the handlers so a shortcut cannot quietly disappear
 * from the documentation.
 */
export interface ShortcutRow {
  keys: string
  action: string
}

export const SHORTCUTS: readonly ShortcutRow[] = [
  { keys: 'Ctrl+O', action: '打开图片' },
  { keys: 'Ctrl+E', action: '导出（格式 / 质量 / 长边 / 目标体积）' },
  { keys: 'Ctrl+Z', action: '撤销' },
  { keys: 'Ctrl+Shift+Z', action: '重做' },
  { keys: 'Ctrl+0', action: '适应窗口' },
  { keys: 'Ctrl+1', action: '实际大小（100%）' },
  { keys: 'Ctrl+滚轮', action: '缩放画布' },
  { keys: '← / →', action: '画布聚焦时缩放一级' },
  { keys: '按住 \\', action: '临时看原图（对比）' },
  { keys: '?', action: '打开这张表' },
  { keys: 'Esc', action: '关闭对话框' },
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <div className="image-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="image-dialog image-shortcuts"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>快捷键</h2>
        <dl className="image-shortcuts-list">
          {SHORTCUTS.map((row) => (
            <div key={row.keys} className="image-shortcuts-row">
              <dt>
                <kbd>{row.keys}</kbd>
              </dt>
              <dd>{row.action}</dd>
            </div>
          ))}
        </dl>
        <div className="image-dialog-actions">
          <button type="button" className="image-dialog-btn primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
