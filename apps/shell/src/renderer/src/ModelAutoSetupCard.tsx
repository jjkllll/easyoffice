import { useEffect, useState } from 'react'
import { llmLabels } from './llm-labels'
import './model-auto-setup.css'
import {
  dismissModelSetup,
  ensureModelSetup,
  subscribeModelSetup,
  type ModelSetupState,
} from './model-auto-setup'

/**
 * Bottom-right download card for the first-launch model preparation. It also
 * starts the one-shot preparation on the main shell window; editors and the
 * help bundle never mount it.
 */
export function ModelAutoSetupCard(): React.JSX.Element | null {
  const [state, setState] = useState<ModelSetupState>({ visible: false, rows: [] })
  useEffect(() => {
    const off = subscribeModelSetup(setState)
    void ensureModelSetup()
    return off
  }, [])
  if (!state.visible || state.rows.length === 0) return null
  const labels = llmLabels(document.documentElement.lang)
  return (
    <aside className="model-setup" role="status" aria-live="polite" aria-label={labels.modelSetupTitle}>
      <div className="model-setup-head">
        <div>
          <h3 className="model-setup-title">{labels.modelSetupTitle}</h3>
          <p className="model-setup-subtitle">{labels.modelSetupSubtitle}</p>
        </div>
        <button
          type="button"
          className="model-setup-close"
          aria-label={labels.alertClose}
          onClick={dismissModelSetup}
        >
          ×
        </button>
      </div>
      <ul className="model-setup-list">
        {state.rows.map((row) => {
          const percent =
            row.total > 0 ? Math.min(100, Math.round((row.received / row.total) * 100)) : null
          const status =
            row.phase === 'waiting'
              ? labels.modelSetupQueued
              : row.phase === 'downloading'
                ? `${labels.downloading}${percent !== null ? ` ${percent}%` : ''}`
                : row.phase === 'verifying'
                  ? labels.verifying
                  : row.phase === 'starting'
                    ? labels.starting
                    : row.phase === 'done'
                      ? labels.modelSetupDone
                      : labels.modelSetupFailed
          const active = row.phase === 'downloading' || row.phase === 'verifying'
          return (
            <li key={row.key} className="model-setup-row">
              <div className="model-setup-row-head">
                <span className="model-setup-row-kind">
                  {row.key === 'decision' ? labels.modelSetupDecision : labels.modelSetupEmbedding}
                </span>
                <span className="model-setup-row-status">{status}</span>
              </div>
              <span className="model-setup-row-model" title={row.label}>{row.label}</span>
              {active && (
                <>
                  <div
                    className="model-setup-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent ?? undefined}
                  >
                    <div className="model-setup-fill" style={{ width: `${percent ?? 0}%` }} />
                  </div>
                  {row.total > 0 && (
                    <span className="model-setup-meta">
                      {formatBytes(row.received)} / {formatBytes(row.total)}
                    </span>
                  )}
                </>
              )}
              {row.phase === 'error' && row.error && (
                <p className="model-setup-error">{row.error}</p>
              )}
            </li>
          )
        })}
      </ul>
    </aside>
  )
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}