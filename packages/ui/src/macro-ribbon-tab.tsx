import { useCallback, useEffect, useState } from 'react'
import { macroLabels } from './strings-macros'
import type { MacroDoc, MacroRunReport } from '../../macros/src'

/** What an app supplies to its ribbon's macro tab. */
export interface MacroRibbonAdapter {
  /** only this app's macros (already filtered/validated by the host) */
  list(): Promise<MacroDoc[]>
  run(macro: MacroDoc): Promise<MacroRunReport>
  onNew(): void
  /** open the editor, optionally on one macro (undefined = pick in the editor) */
  onEdit(macro?: MacroDoc): void | Promise<void>
  /** open the manager (list, reorder, delete, add) */
  onManage?(): void
  /** which app's saved order applies (docs | sheets | …) */
  orderKey?: string
  /** reveal the macro folder / its logs in the OS file manager */
  openFolder?(which: 'macros' | 'logs'): void
  /** whether the AI panel's quick-run bar is shown for this app */
  barVisible?: boolean
  onToggleBar?(): void
}

const MAX_CHIPS = 6

/**
 * The body of an editor's own "宏" ribbon tab: this app's macros as run
 * buttons, plus the management and settings entries. A macro for another app is
 * never listed here — each window manages its own set.
 */
export function MacroRibbonTab({
  adapter,
  lang,
}: {
  adapter: MacroRibbonAdapter
  lang: string
}): React.JSX.Element {
  const labels = macroLabels(lang)
  const [macros, setMacros] = useState<MacroDoc[]>([])
  const [order, setOrder] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      const listed = await adapter.list()
      setMacros(listed)
      // the manager's order is what the ribbon shows; unknown ids fall to the end
      const api = (globalThis as { macroApi?: { getOrder(app: string): Promise<string[]> } })
        .macroApi
      setOrder(api && adapter.orderKey ? await api.getOrder(adapter.orderKey) : [])
    } catch {
      setMacros([])
    }
  }, [adapter])

  useEffect(() => {
    void load()
    return (
      globalThis as { macroApi?: { onChanged(handler: () => void): () => void } }
    ).macroApi?.onChanged(() => void load())
  }, [load])

  const run = async (macro: MacroDoc): Promise<void> => {
    if (busy) return
    setBusy(macro.id)
    setStatus({ ok: true, text: `${macro.name} …` })
    try {
      const report = await adapter.run(macro)
      setStatus(
        report.ok
          ? {
              ok: true,
              text: labels.applied
                .replace('{n}', String(report.steps.length))
                .replace('{c}', String(report.changed)),
            }
          : { ok: false, text: labels.failed.replace('{why}', report.stop?.message ?? macro.name) },
      )
    } catch (error) {
      setStatus({
        ok: false,
        text: labels.failed.replace(
          '{why}',
          error instanceof Error ? error.message : String(error),
        ),
      })
    } finally {
      setBusy(null)
      void load()
    }
  }

  const rank = new Map(order.map((id, index) => [id, index]))
  const ordered = [...macros].sort((a, b) => {
    const ra = rank.get(a.id)
    const rb = rank.get(b.id)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return a.name.localeCompare(b.name)
  })
  const shown = ordered.slice(0, MAX_CHIPS)
  const more = ordered.length - shown.length
  // the ribbon lists and manages this app's macros; running them stays with the
  // AI panel's quick-run bar (and the home library for file macros)
  void run

  return (
    <div className="macro-rb" role="group" aria-label={labels.title}>
      <div className="macro-rb-group">
        <div className="macro-rb-items">
          {shown.map((macro) => (
            <button
              key={macro.id}
              type="button"
              className="macro-rb-big"
              disabled={busy !== null}
              title={macro.description ?? macro.id}
              onClick={() => void adapter.onEdit(macro)}
            >
              <span className="macro-rb-icon" aria-hidden="true">
                ▤
              </span>
              <span className="macro-rb-caption">{busy === macro.id ? '…' : macro.name}</span>
              {macro.forEach && <span className="macro-rb-note">批量</span>}
            </button>
          ))}
          {more > 0 && (
            <button type="button" className="macro-rb-big" onClick={() => adapter.onEdit()}>
              <span className="macro-rb-icon" aria-hidden="true">
                ⋯
              </span>
              <span className="macro-rb-caption">+{more}</span>
            </button>
          )}
          {macros.length === 0 && <span className="macro-rb-empty">本界面还没有宏</span>}
        </div>
        <div className="macro-rb-label">本界面宏</div>
      </div>

      <span className="macro-rb-sep" aria-hidden="true" />

      <div className="macro-rb-group">
        <div className="macro-rb-items">
          <button type="button" className="macro-rb-big" onClick={() => adapter.onNew()}>
            <span className="macro-rb-icon" aria-hidden="true">
              ＋
            </span>
            <span className="macro-rb-caption">{labels.newMacro}</span>
          </button>
          <button type="button" className="macro-rb-big" onClick={() => adapter.onManage?.()}>
            <span className="macro-rb-icon" aria-hidden="true">
              ⚙
            </span>
            <span className="macro-rb-caption">管理…</span>
          </button>
          <button type="button" className="macro-rb-big" onClick={() => void load()}>
            <span className="macro-rb-icon" aria-hidden="true">
              ↻
            </span>
            <span className="macro-rb-caption">刷新</span>
          </button>
        </div>
        <div className="macro-rb-label">管理</div>
      </div>

      <span className="macro-rb-sep" aria-hidden="true" />

      <div className="macro-rb-group">
        <div className="macro-rb-items">
          {adapter.onToggleBar && (
            <button
              type="button"
              className={`macro-rb-small${adapter.barVisible ? ' on' : ''}`}
              aria-pressed={adapter.barVisible === true}
              onClick={() => adapter.onToggleBar?.()}
            >
              <span className="macro-rb-check" aria-hidden="true">
                {adapter.barVisible ? '✓' : ''}
              </span>
              面板动作条
            </button>
          )}
          <button
            type="button"
            className="macro-rb-small"
            onClick={() => adapter.openFolder?.('macros')}
          >
            <span className="macro-rb-check" aria-hidden="true" />
            宏文件夹
          </button>
          <button
            type="button"
            className="macro-rb-small"
            onClick={() => adapter.openFolder?.('logs')}
          >
            <span className="macro-rb-check" aria-hidden="true" />
            运行日志
          </button>
        </div>
        <div className="macro-rb-label">设置</div>
      </div>

      {status && (
        <span className={`macro-rb-status${status.ok ? '' : ' error'}`} role="status">
          {status.text}
        </span>
      )}
    </div>
  )
}
