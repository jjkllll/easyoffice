import { useEffect, useState } from 'react'
import {
  VOICE_MODEL_CATALOG,
  voiceModelDownloadBytes,
  voiceModelRuntimeLabel,
  voiceModelSelectable,
} from '@easyoffice/ai-provider/browser'
import type { AiSettings } from '@easyoffice/ai-provider/browser'
import type { VoiceCatalogSnapshot, VoiceModelState, VoiceProgress } from '../../shared/home-api'
import { useI18n } from './locale'
import { voiceLabels } from './voice-labels'

/**
 * The speech-model list shared by Settings › Local models: one row per catalog
 * entry with its on-disk state, a download / cancel / delete / import action and
 * the disk usage of the model folder.
 *
 * Downloads are actions, not settings: they run in the main process and push
 * progress over one broadcast channel, so closing and reopening the modal keeps
 * showing the truth.
 */

function formatBytes(bytes: number): string {
  if (!bytes) return '—'
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

function percentOf(progress: VoiceProgress | undefined): number | null {
  if (!progress || progress.phase !== 'download' || !progress.total) return null
  return Math.min(100, Math.round((progress.received / progress.total) * 100))
}

export function VoiceModelTable(): React.JSX.Element {
  const { lang } = useI18n()
  const labels = voiceLabels(lang)
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [catalog, setCatalog] = useState<VoiceCatalogSnapshot | null>(null)
  const [progress, setProgress] = useState<Record<string, VoiceProgress>>({})
  const [busyRow, setBusyRow] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)

  const refreshCatalog = () => {
    void window.aiOffice.getVoiceCatalog?.().then(setCatalog)
  }

  useEffect(() => {
    let alive = true
    const load = () => {
      void window.aiOffice.getAiSettings?.().then((next) => {
        if (alive && next) setSettings(next)
      })
      void window.aiOffice.getVoiceCatalog?.().then((next) => {
        if (alive) setCatalog(next)
      })
    }
    load()
    const offSettings = window.aiOffice.onAiSettingsChanged?.(load)
    const offProgress = window.aiOffice.onVoiceProgress?.((next) => {
      setProgress((prev) => ({ ...prev, [next.modelId]: next }))
      if (next.phase === 'done' || next.phase === 'error' || next.phase === 'cancelled') {
        setBusyRow(null)
        refreshCatalog()
      }
    })
    return () => {
      alive = false
      offSettings?.()
      offProgress?.()
    }
  }, [])

  const stateOf = (id: string): VoiceModelState | undefined =>
    catalog?.models.find((model) => model.id === id)

  const currentModelId = settings?.voice?.local.modelId ?? ''
  const activeRuntime = settings?.voice?.local.runtime ?? 'builtin'
  const downloadSource = settings?.voice?.local.downloadSource ?? 'auto'

  const run = async (id: string, action: () => Promise<unknown>) => {
    setBusyRow(id)
    try {
      await action()
    } catch {
      // the main process reports the reason through the progress channel
    } finally {
      setBusyRow(null)
      refreshCatalog()
    }
  }

  const selectModel = (id: string) => {
    void window.aiOffice.getAiSettings?.().then((current) => {
      if (!current?.voice) return
      void window.aiOffice.setAiSettings({
        ...current,
        voice: { ...current.voice, local: { ...current.voice.local, modelId: id } },
      })
    })
  }

  const removeModel = async (id: string) => {
    await run(id, () => window.aiOffice.voiceDeleteModel(id))
    setConfirming(null)
    void window.aiOffice.getAiSettings?.().then((next) => {
      if (next) setSettings(next)
    })
  }

  const installed = VOICE_MODEL_CATALOG.filter((model) => stateOf(model.id)?.installed)

  return (
    <div className="set-voice-models">
      <div className="set-field">
        <div className="set-field-text">
          <div className="set-field-label">{labels.diskUsage}</div>
          <div className="set-field-desc">
            {formatBytes(catalog?.totalBytes ?? 0)} / {formatBytes(catalog?.freeBytes ?? 0)} ·{' '}
            {catalog?.root ?? '—'}
          </div>
        </div>
        <button className="set-btn" onClick={() => void window.aiOffice.openVoiceModelDir?.()}>
          {labels.openDir}
        </button>
      </div>

      <div className="set-voice-list">
        {VOICE_MODEL_CATALOG.map((model) => {
          const state = stateOf(model.id)
          const active = progress[model.id]
          const busy =
            busyRow === model.id || active?.phase === 'download' || active?.phase === 'extract'
          const percent = percentOf(active)
          const status = busy
            ? labels.statusBusy
            : state?.installed
              ? labels.statusReady
              : state?.broken
                ? labels.statusBroken
                : labels.statusMissing
          const expected = voiceModelDownloadBytes(model)
          const size = state?.bytes
            ? formatBytes(state.bytes)
            : expected
              ? `~${formatBytes(expected)}`
              : '—'
          return (
            <div className="set-voice-row" key={model.id}>
              <div className="set-voice-info">
                <div className="set-voice-name">
                  {model.label}
                  <span className="set-voice-langs">{model.languages.join(' · ')}</span>
                  {model.streaming && (
                    <span className="set-voice-badge">{labels.modeStreaming}</span>
                  )}
                  <span className="set-voice-badge">{voiceModelRuntimeLabel(model.runtime)}</span>
                </div>
                <div className="set-voice-meta">
                  {status} · {size}
                  {percent !== null && ` · ${percent}%`}
                  {currentModelId === model.id && ` · ${labels.currentModel}`}
                  {!busy && state?.partialBytes ? ` · ${formatBytes(state.partialBytes)}` : ''}
                </div>
                {active?.phase === 'download' && (
                  <div className="set-voice-bar">
                    <span style={{ width: `${percent ?? 0}%` }} />
                  </div>
                )}
              </div>
              <div className="set-voice-actions">
                {busy && active?.phase === 'download' && (
                  <button
                    className="set-btn"
                    onClick={() => void window.aiOffice.voiceCancel?.(model.id)}
                  >
                    {labels.cancel}
                  </button>
                )}
                {!busy && (
                  <>
                    {state?.installed ? (
                      <>
                        {voiceModelSelectable(model) &&
                          model.runtime === activeRuntime &&
                          currentModelId !== model.id && (
                            <button className="set-btn" onClick={() => selectModel(model.id)}>
                              {labels.setCurrent}
                            </button>
                          )}
                        {confirming === model.id ? (
                          <button
                            className="set-btn danger"
                            onClick={() => void removeModel(model.id)}
                          >
                            {labels.deleteConfirm}
                          </button>
                        ) : (
                          <button className="set-btn" onClick={() => setConfirming(model.id)}>
                            {labels.delete}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <button
                          className="set-btn primary"
                          onClick={() =>
                            void run(model.id, () =>
                              window.aiOffice.voiceDownload(model.id, downloadSource),
                            )
                          }
                        >
                          {state?.partialBytes ? labels.resume : labels.download}
                        </button>
                        <button
                          className="set-btn"
                          onClick={() =>
                            void run(model.id, () => window.aiOffice.voiceImportModel(model.id))
                          }
                        >
                          {labels.importLabel}
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {installed.length === 0 && (
        <div className="set-field-desc set-ai-note">{labels.noModelInstalled}</div>
      )}
    </div>
  )
}
