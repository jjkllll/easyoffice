import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { llmFill, llmLabels } from './llm-labels'
import type { DownloadProgressEvent } from './local-models-api'

/**
 * One failure dialog for every model list (language models, decision models,
 * imported ones). A download that silently does nothing is the worst outcome,
 * and "not enough disk space" is the one failure a plain toast cannot explain:
 * the remedy is a different folder, so the dialog offers it.
 */

export type ModelAlert = {
  kind: 'disk' | 'checksum' | 'network' | 'unknown'
  message: string
}

/** Track the last failed download and turn it into one alert object. */
export function useDownloadAlert(): {
  alert: ModelAlert | null
  dismiss: () => void
  /** feed every progress event here */
  onEvent: (event: DownloadProgressEvent) => void
} {
  const [alert, setAlert] = useState<ModelAlert | null>(null)
  const dismiss = useCallback(() => setAlert(null), [])
  const onEvent = useCallback((event: DownloadProgressEvent) => {
    if (event.phase !== 'error') return
    setAlert({ kind: event.errorCode ?? 'unknown', message: event.error ?? '' })
  }, [])
  // memoized so a caller can list this object as an effect dependency
  return useMemo(() => ({ alert, dismiss, onEvent }), [alert, dismiss, onEvent])
}

export function DownloadAlert({
  alert,
  onDismiss,
  onChangeFolder,
}: {
  alert: ModelAlert
  onDismiss(): void
  onChangeFolder?(): void
}): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  if (!mounted) return <></>
  const title =
    alert.kind === 'disk'
      ? labels.alertDiskTitle
      : alert.kind === 'checksum'
        ? labels.alertChecksumTitle
        : alert.kind === 'network'
          ? labels.alertNetworkTitle
          : labels.alertUnknownTitle
  const body =
    alert.kind === 'disk'
      ? labels.alertDiskBody
      : alert.kind === 'checksum'
        ? labels.alertChecksumBody
        : alert.kind === 'network'
          ? labels.alertNetworkBody
          : labels.alertUnknownBody
  return createPortal(
    <div
      className="macro-mgr-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onDismiss()
      }}
    >
      <div className="macro-mgr" role="alertdialog" aria-modal="true" aria-label={title}>
        <h2 className="set-llm-alert-title">{title}</h2>
        <p className="set-llm-note">{body}</p>
        {alert.message && <p className="set-llm-warn set-llm-alert-detail">{alert.message}</p>}
        <div className="set-llm-row">
          {alert.kind === 'disk' && onChangeFolder && (
            <button type="button" className="set-llm-btn primary" onClick={onChangeFolder}>
              {labels.modelsFolderChange}
            </button>
          )}
          <button type="button" className="set-llm-btn" onClick={onDismiss}>
            {llmFill(labels.alertClose, {})}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
