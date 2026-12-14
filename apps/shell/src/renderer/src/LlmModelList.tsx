import { useCallback, useEffect, useState } from 'react'
import { LLM_CATALOG, type ModelSpec } from '../../../../../packages/local-models/src'
import { localModelsApi, type DownloadProgressEvent } from './local-models-api'
import { upsertCustomEndpoint } from '@easyoffice/ai-provider/browser'
import { llmFill, llmLabels } from './llm-labels'

/**
 * The language-model pane of 本地模型管理: every catalog model as one row, with
 * download / start / set-as-current / delete and live progress. Laid out exactly
 * like the speech list next to it (same `set-voice-*` rows), so the four kinds
 * read as four of the same thing.
 */
export function LlmModelList(): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [installed, setInstalled] = useState<Array<{ id: string; label: string; sizeGB: number }>>(
    [],
  )
  const [activeId, setActiveId] = useState('')
  const [runningId, setRunningId] = useState<string | null>(null)
  /** the window main will start each model at on this machine, once it answers */
  const [windows, setWindows] = useState<Record<string, number>>({})
  const [runningWindow, setRunningWindow] = useState<number | null>(null)
  const [progress, setProgress] = useState<DownloadProgressEvent | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setInstalled(await bridge.installed())
    setActiveId(await bridge.active())
    const status = await bridge.runtimeStatus()
    setRunningId(status.running ? status.modelId : null)
    setRunningWindow(status.running ? (status.context ?? null) : null)
    setWindows(await bridge.windows())
  }, [])

  useEffect(() => {
    void load()
    const bridge = localModelsApi()
    return bridge?.onProgress((event) => {
      setProgress(event)
      if (event.phase === 'done') {
        setNotice(null)
        void load()
      } else if (event.phase === 'error') {
        setNotice(event.error ?? 'download failed')
      }
    })
  }, [load])

  const start = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    try {
      // no window is passed: main picks the largest one this machine can hold
      await bridge.startRuntime({ modelId })
      await bridge.setActive(modelId)
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const stop = async (): Promise<void> => {
    await localModelsApi()?.stopRuntime()
    await load()
  }

  const apply = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    const office = window.aiOffice
    if (!bridge || !office?.getAiSettings || !office.setAiSettings) return
    try {
      const info = await bridge.endpoint()
      const spec = LLM_CATALOG.find((entry) => entry.id === modelId)
      const settings = await office.getAiSettings()
      const next = upsertCustomEndpoint(
        settings,
        {
          id: 'local-llama',
          name: 'Local model (llama.cpp)',
          baseUrl: info.baseUrl,
          apiKey: info.apiKey,
          model: modelId,
          api: 'openai-compatible',
          idleTimeoutMs: 120_000,
          compat: { vision: false },
          modelProfiles: [
            {
              id: modelId,
              contextWindow: info.context ?? spec?.contextTokens ?? 16_384,
              maxTokens: 4_096,
              vision: false,
            },
          ],
          models: [modelId],
        },
        true,
      )
      await office.setAiSettings({ ...next, provider: 'custom' })
      setNotice('已写入模型端点并设为当前模型。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const busyId =
    progress && !['done', 'error', 'cancelled'].includes(progress.phase) ? progress.modelId : null
  /** a window under 16k cannot hold the agent prompt plus a document: say so, once */
  const tightWindow =
    Object.keys(windows).length > 0 && Math.min(...Object.values(windows)) < 16_384

  const importModels = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setImporting(true)
    setNotice(null)
    try {
      const result = await bridge.importModels()
      if (result.errors.length > 0) {
        setNotice(result.errors.map((entry) => `${entry.file}: ${entry.error}`).join('\n'))
      }
      await load()
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="set-voice-list">
      <div className="set-voice-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="set-btn" disabled={importing} onClick={() => void importModels()}>
          {importing ? labels.importing : labels.importGguf}
        </button>
      </div>
      {LLM_CATALOG.map((spec: ModelSpec) => {
        const entry = installed.find((item) => item.id === spec.id)
        const running = runningId === spec.id
        const downloading = busyId === spec.id
        const percent =
          downloading && progress && progress.total > 0
            ? Math.round((progress.received / progress.total) * 100)
            : null
        const status = downloading
          ? progress?.phase === 'verifying'
            ? labels.verifying
            : labels.downloading
          : entry
            ? labels.installed
            : labels.notInstalled
        const size = entry
          ? llmFill(labels.downloadSize, { n: entry.sizeGB })
          : `~${llmFill(labels.downloadSize, { n: spec.weightGB })}`
        return (
          <div className="set-voice-row" key={spec.id} data-window={windows[spec.id] ?? 'none'}>
            <div className="set-voice-info">
              <div className="set-voice-name">
                {spec.label}
                {spec.toolCalling && <span className="set-voice-badge">{labels.toolCalling}</span>}
                {activeId === spec.id && (
                  <span className="set-voice-badge">{labels.currentModel}</span>
                )}
              </div>
              <div className="set-voice-meta">
                {status} · {size}
                {percent !== null && ` · ${percent}%`}
                {spec.contextTokens > 0 &&
                  ` · ${Math.round((windows[spec.id] ?? spec.contextTokens) / 1024)}k ${labels.contextShort}`}
                {running && runningWindow !== null && runningWindow !== windows[spec.id] && (
                  ` (${labels.windowShort} ${Math.round(runningWindow / 1024)}k)`
                )}
              </div>
              {downloading && (
                <div className="set-voice-bar">
                  <span style={{ width: `${percent ?? 0}%` }} />
                </div>
              )}
            </div>
            <div className="set-voice-actions">
              {downloading && (
                <button
                  className="set-btn"
                  onClick={() => void localModelsApi()?.cancelDownload(spec.id)}
                >
                  {labels.cancel}
                </button>
              )}
              {!downloading && !entry && (
                <button
                  className="set-btn primary"
                  disabled={busyId !== null}
                  onClick={() => {
                    setNotice(null)
                    void localModelsApi()
                      ?.download(spec.id)
                      .catch((error: unknown) =>
                        setNotice(error instanceof Error ? error.message : String(error)),
                      )
                  }}
                >
                  {labels.download}
                </button>
              )}
              {!downloading && entry && (
                <>
                  <button
                    className="set-btn"
                    disabled={running || runningId !== null}
                    onClick={() => void start(spec.id)}
                  >
                    {labels.start}
                  </button>
                  <button
                    className="set-btn"
                    disabled={!running}
                    onClick={() => void apply(spec.id)}
                  >
                    {labels.useLocal}
                  </button>
                  <button
                    className="set-btn"
                    disabled={running}
                    onClick={() =>
                      void localModelsApi()
                        ?.remove(spec.id)
                        .then(() => load())
                        .catch((error: unknown) =>
                          setNotice(error instanceof Error ? error.message : String(error)),
                        )
                    }
                  >
                    {labels.remove}
                  </button>
                </>
              )}
            </div>
          </div>
        )
      })}
      {runningId !== null && (
        <div className="set-voice-actions">
          <button className="set-btn" onClick={() => void stop()}>
            {labels.stop}
          </button>
        </div>
      )}
      {notice && <p className="set-llm-warn">{notice}</p>}
      {tightWindow && <p className="set-llm-note">{labels.windowTight}</p>}
    </div>
  )
}
