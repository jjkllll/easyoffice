import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { macroLabels } from './strings-macros'
import type { MacroDoc } from '../../macros/src'

/** Structural access to the shell's macro folder (kept free of app typings). */
interface MacroBridgeLike {
  list(): Promise<{
    macros: Array<{ macro: MacroDoc; builtin: boolean; text?: string }>
    errors: Array<{ file: string; message: string }>
  }>
  remove(id: string): Promise<{ ok: boolean; error?: string }>
  getOrder(app: string): Promise<string[]>
  setOrder(app: string, ids: string[]): Promise<void>
  restoreBuiltins(): Promise<void>
  onChanged(handler: () => void): () => void
}

function bridge(): MacroBridgeLike | undefined {
  return (globalThis as { macroApi?: MacroBridgeLike }).macroApi
}

export interface MacroManagerProps {
  app: string
  lang: string
  onClose(): void
  /** open the editor (new macro, or an existing one with its text) */
  onEdit(draft?: string): void
}

/**
 * The manager behind an editor's 宏 tab: this app's macros in their saved
 * order, reorderable, editable and removable. Adding one lands in the same list
 * (and therefore in the ribbon's first six).
 */
export function MacroManager({ app, lang, onClose, onEdit }: MacroManagerProps): React.JSX.Element {
  const labels = macroLabels(lang)
  const [rows, setRows] = useState<Array<{ macro: MacroDoc; builtin: boolean; text?: string }>>([])
  const [order, setOrder] = useState<string[]>([])
  const [errors, setErrors] = useState<Array<{ file: string; message: string }>>([])
  const [status, setStatus] = useState<string | null>(null)
  const api = bridge()

  const load = useCallback(async (): Promise<void> => {
    if (!api) return
    try {
      const [listed, saved] = await Promise.all([api.list(), api.getOrder(app)])
      setRows(listed.macros.filter((entry) => entry.macro.app === app || entry.macro.app === 'any'))
      setOrder(saved)
      setErrors(listed.errors)
    } catch {
      setRows([])
    }
  }, [api, app])

  useEffect(() => {
    void load()
    return api?.onChanged(() => void load())
  }, [api, load])

  /** saved order first, then anything new in file order */
  const sorted = useMemo(() => {
    const rank = new Map(order.map((id, index) => [id, index]))
    return [...rows].sort((a, b) => {
      const ra = rank.get(a.macro.id)
      const rb = rank.get(b.macro.id)
      if (ra !== undefined && rb !== undefined) return ra - rb
      if (ra !== undefined) return -1
      if (rb !== undefined) return 1
      return a.macro.name.localeCompare(b.macro.name)
    })
  }, [rows, order])

  const persist = async (next: typeof sorted): Promise<void> => {
    if (!api) return
    const ids = next.map((entry) => entry.macro.id)
    setOrder(ids)
    await api.setOrder(app, ids)
  }

  const move = async (index: number, delta: number): Promise<void> => {
    const target = index + delta
    if (target < 0 || target >= sorted.length) return
    const next = [...sorted]
    const [item] = next.splice(index, 1)
    if (!item) return
    next.splice(target, 0, item)
    await persist(next)
  }

  return createPortal(
    <div
      className="macro-mgr-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="macro-mgr" role="dialog" aria-modal="true" aria-label={labels.manage}>
        <header className="macro-mgr-head">
          <h2>{labels.manage}</h2>
          <button type="button" className="macro-mgr-btn primary" onClick={() => onEdit()}>
            {labels.newMacro}
          </button>
          <button
            type="button"
            className="macro-mgr-btn"
            title="恢复被移除的内置模板"
            onClick={() => {
              if (!api) return
              void api.restoreBuiltins().then(() => {
                setStatus(null)
                void load()
              })
            }}
          >
            恢复内置
          </button>
          <button type="button" className="macro-mgr-btn" onClick={onClose}>
            {labels.close}
          </button>
        </header>

        <p className="macro-mgr-hint">
          这里的顺序就是功能区「宏」里按钮的顺序，前 6 个直接显示，其余收进 +N。
        </p>

        {sorted.length === 0 && <p className="macro-mgr-empty">本界面还没有宏。</p>}

        <ul className="macro-mgr-list">
          {sorted.map((entry, index) => (
            <li key={entry.macro.id} className="macro-mgr-row">
              <span className="macro-mgr-index">{index + 1}</span>
              <span className="macro-mgr-name" title={entry.macro.description ?? entry.macro.id}>
                {entry.macro.name}
                {entry.builtin && <span className="macro-mgr-badge">{labels.builtin}</span>}
                {index >= 6 && <span className="macro-mgr-badge">收起</span>}
              </span>
              <span className="macro-mgr-actions">
                <button
                  type="button"
                  className="macro-mgr-icon"
                  aria-label="上移"
                  disabled={index === 0}
                  onClick={() => void move(index, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="macro-mgr-icon"
                  aria-label="下移"
                  disabled={index === sorted.length - 1}
                  onClick={() => void move(index, 1)}
                >
                  ↓
                </button>
                <button type="button" className="macro-mgr-btn" onClick={() => onEdit(entry.text)}>
                  编辑
                </button>
                <button
                  type="button"
                  className="macro-mgr-btn danger"
                  title={entry.builtin ? '移除内置模板（可在底部恢复）' : '删除这个宏文件'}
                  onClick={() => {
                    if (!api) return
                    void api.remove(entry.macro.id).then((result) => {
                      if (!result.ok) {
                        setStatus(result.error ?? '删除失败')
                        return
                      }
                      setStatus(null)
                      void load()
                    })
                  }}
                >
                  删除
                </button>
              </span>
            </li>
          ))}
        </ul>

        {status && <p className="macro-mgr-error">{status}</p>}
        {errors.length > 0 && (
          <details className="macro-mgr-errors">
            <summary>无法加载的宏文件（{errors.length}）</summary>
            <ul>
              {errors.map((error) => (
                <li key={error.file}>
                  <code>{error.file}</code> — {error.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>,
    document.body,
  )
}
