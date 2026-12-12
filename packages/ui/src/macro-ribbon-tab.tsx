import { useCallback, useEffect, useState } from 'react'
import { macroLabels } from './strings-macros'
import type { MacroDoc, MacroRunReport } from '../../macros/src'

/** What an app supplies to its ribbon's macro tab. */
export interface MacroRibbonAdapter {
  /** only this app's macros (already filtered/validated by the host) */
  list(): Promise<MacroDoc[]>
  run(macro: MacroDoc): Promise<MacroRunReport>
  onNew(): void
  onEdit(macro?: MacroDoc): void
  /** reveal the macro folder / its logs in the OS file manager */
  openFolder?(which: 'macros' | 'logs'): void
  /** whether the AI panel's quick-run bar is shown for this app */
  barVisible?: boolean
  onToggleBar?(): void
}

const MAX_CHIPS = 8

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
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setMacros(await adapter.list())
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

  const shown = macros.slice(0, MAX_CHIPS)
  const more = macros.length - shown.length

  return (
    <div className="macro-ribbon">
      <div className="macro-ribbon-group">
        <div className="macro-ribbon-body">
          {shown.map((macro) => (
            <button
              key={macro.id}
              type="button"
              className="macro-ribbon-big"
              disabled={busy !== null}
              title={macro.description ?? macro.id}
              onClick={() => void run(macro)}
            >
              <span className="macro-ribbon-big-name">{busy === macro.id ? '…' : macro.name}</span>
              {macro.forEach && <span className="macro-ribbon-big-note">批量</span>}
            </button>
          ))}
          {more > 0 && (
            <button type="button" className="macro-ribbon-big" onClick={() => adapter.onEdit()}>
              <span className="macro-ribbon-big-name">+{more}</span>
            </button>
          )}
          {macros.length === 0 && <span className="macro-ribbon-empty">本界面还没有宏</span>}
        </div>
        <div className="macro-ribbon-title">本界面宏</div>
      </div>

      <div className="macro-ribbon-group">
        <div className="macro-ribbon-body">
          <button type="button" className="macro-ribbon-btn" onClick={() => adapter.onNew()}>
            {labels.newMacro}
          </button>
          <button type="button" className="macro-ribbon-btn" onClick={() => adapter.onEdit()}>
            管理…
          </button>
          <button type="button" className="macro-ribbon-btn" onClick={() => void load()}>
            刷新
          </button>
        </div>
        <div className="macro-ribbon-title">管理</div>
      </div>

      <div className="macro-ribbon-group">
        <div className="macro-ribbon-body">
          {adapter.onToggleBar && (
            <button
              type="button"
              className={`macro-ribbon-btn${adapter.barVisible ? ' on' : ''}`}
              aria-pressed={adapter.barVisible === true}
              onClick={() => adapter.onToggleBar?.()}
            >
              面板动作条
            </button>
          )}
          <button
            type="button"
            className="macro-ribbon-btn"
            onClick={() => adapter.openFolder?.('macros')}
          >
            宏文件夹
          </button>
          <button
            type="button"
            className="macro-ribbon-btn"
            onClick={() => adapter.openFolder?.('logs')}
          >
            运行日志
          </button>
        </div>
        <div className="macro-ribbon-title">设置</div>
      </div>

      {status && (
        <span className={`macro-ribbon-status${status.ok ? '' : ' error'}`} role="status">
          {status.text}
        </span>
      )}
    </div>
  )
}
