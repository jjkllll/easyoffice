import { useCallback, useEffect, useState } from 'react'
import type { ModelSpec } from '../../../../../packages/local-models/src'
import { localModelsApi, type DownloadProgressEvent } from './local-models-api'
import { upsertCustomEndpoint } from '@easyoffice/ai-provider/browser'
import { DownloadAlert, useDownloadAlert } from './local-models-alert'
import { llmFill, llmLabels } from './llm-labels'

/**
 * The language-model pane of 本地模型管理: every catalog model as one row, with
 * download / start / set-as-current / delete and live progress. Laid out exactly
 * like the speech list next to it (same `set-voice-*` rows), so the four kinds
 * read as four of the same thing.
 */
export interface ModelListProps {
  /** which catalogue this list shows */
  catalog: readonly ModelSpec[]
  /** which runtime slot a "start" goes to */
  role: 'chat' | 'decision'
  /** keep a long catalogue inside a bounded scrolling container */
  scrollable?: boolean
}

export function ModelRowList({
  catalog,
  role,
  scrollable = false,
}: ModelListProps): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [installed, setInstalled] = useState<
    Array<{
      id: string
      label: string
      sizeGB: number
      decisionCapable?: boolean
      imported?: boolean
      paramsB?: number
      quantization?: string
      contextTokens?: number
      toolCalling?: boolean
    }>
  >([])
  const [activeId, setActiveId] = useState('')
  const [runningId, setRunningId] = useState<string | null>(null)
  /** the window main will start each model at on this machine, once it answers */
  const [windows, setWindows] = useState<Record<string, number>>({})
  const [runningWindow, setRunningWindow] = useState<number | null>(null)
  const [progress, setProgress] = useState<DownloadProgressEvent | null>(null)
  const failure = useDownloadAlert()
  const [notice, setNotice] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setInstalled(await bridge.installed())
    setActiveId(await bridge.active())
    const status = await bridge.runtimeStatus()
    const up = (status.roles ?? []).includes(role)
    setRunningId(up ? status.modelId : null)
    setRunningWindow(up ? (status.context ?? null) : null)
    setWindows(await bridge.windows())
  }, [role])

  useEffect(() => {
    void load()
    const bridge = localModelsApi()
    return bridge?.onProgress((event) => {
      setProgress(event)
      if (event.phase === 'done') {
        setNotice(null)
        void load()
      } else if (event.phase === 'error') {
        failure.onEvent(event)
      }
    })
  }, [load, failure])

  const start = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    try {
      // a decision model runs in its own slot and is never "the chat model";
      // a chat model lets main pick the largest window the machine can hold
      await bridge.startRuntime(role === 'decision' ? { modelId, role: 'decision' } : { modelId })
      if (role === 'chat') await bridge.setActive(modelId)
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const stop = async (): Promise<void> => {
    await localModelsApi()?.stopRuntime(role)
    await load()
  }

  const extraSpecs: ModelSpec[] = installed
    .filter(
      (entry) =>
        !catalog.some((spec) => spec.id === entry.id) &&
        (role === 'decision' ? entry.decisionCapable === true : entry.decisionCapable !== true),
    )
    .map((entry) => ({
      id: entry.id,
      kind: 'llm',
      label: entry.label,
      paramsB: entry.paramsB ?? 0,
      quantization: entry.quantization ?? 'GGUF',
      weightGB: entry.sizeGB,
      contextTokens: entry.contextTokens ?? 0,
      toolCalling: entry.toolCalling === true,
      license: null,
      ...(role === 'decision'
        ? { role: 'decision' as const, api: 'systemone' as const, structuredOutput: true }
        : { role: 'chat' as const }),
      sources: {},
    }))
  const rows = [...catalog, ...extraSpecs]

  const apply = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    const office = window.aiOffice
    if (!bridge || !office?.getAiSettings || !office.setAiSettings) return
    try {
      const info = await bridge.endpoint()
      const spec = rows.find((entry) => entry.id === modelId)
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

  const download = async (modelId: string): Promise<void> => {
    let source: string | undefined
    let mirrorBase: string | undefined
    try {
      const settings = await window.aiOffice?.getAiSettings?.()
      source = settings?.localLlm?.downloadSource
      mirrorBase = settings?.localLlm?.mirrorBase
    } catch {
      // fall back to the main process's auto choice
    }
    await localModelsApi()?.download(modelId, source, mirrorBase)
  }

  const importModels = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setImporting(true)
    setNotice(null)
    try {
      const result = await bridge.importModels(role)
      if (result.errors.length > 0) {
        setNotice(result.errors.map((entry) => `${entry.file}: ${entry.error}`).join('\n'))
      }
      await load()
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className={`set-voice-list${scrollable ? ' is-scroll' : ''}`}>
      {failure.alert && (
        <DownloadAlert
          alert={failure.alert}
          onDismiss={failure.dismiss}
          onChangeFolder={() => {
            failure.dismiss()
            void (
              localModelsApi() as unknown as {
                pickModelsDir?: () => Promise<{ ok: boolean }>
              }
            )
              ?.pickModelsDir?.()
              .then((result) => {
                if (result?.ok) void load()
              })
          }}
        />
      )}
      <div className="set-voice-actions" style={{ justifyContent: 'flex-end' }}>
        <button className="set-btn" disabled={importing} onClick={() => void importModels()}>
          {importing ? labels.importing : labels.importGguf}
        </button>
      </div>
      {rows.map((spec: ModelSpec) => {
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
                {spec.role === 'decision' && (
                  <span className="set-voice-badge">{labels.decisionTitle}</span>
                )}
                {spec.toolCalling && <span className="set-voice-badge">{labels.toolCalling}</span>}
                {activeId === spec.id && (
                  <span className="set-voice-badge">{labels.currentModel}</span>
                )}
              </div>
              <div className="set-voice-meta">
                {status}
                {percent !== null && ` · ${percent}%`}
                {spec.contextTokens > 0 &&
                  ` · ${Math.round((windows[spec.id] ?? spec.contextTokens) / 1024)}k ${labels.contextShort}`}
                {running &&
                  runningWindow !== null &&
                  runningWindow !== windows[spec.id] &&
                  ` (${labels.windowShort} ${Math.round(runningWindow / 1024)}k)`}
                {` · ${labels.modelSize} ${size}`}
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
                    void download(spec.id).catch((error: unknown) =>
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
                  {/* only a chat model can become the chat model */}
                  {role === 'chat' && (
                    <button
                      className="set-btn"
                      disabled={!running}
                      onClick={() => void apply(spec.id)}
                    >
                      {labels.useLocal}
                    </button>
                  )}
                  {/* two-step delete: the first click asks, the second removes —
                      a delete that looks dead gets reported as a bug */}
                  <button
                    className="set-btn"
                    disabled={running}
                    onClick={() => {
                      const bridge = localModelsApi()
                      if (!bridge) {
                        setNotice('宿主桥不可用，无法删除')
                        return
                      }
                      if (pendingDelete !== spec.id) {
                        setPendingDelete(spec.id)
                        return
                      }
                      setPendingDelete(null)
                      void bridge
                        .remove(spec.id)
                        .then(() => load())
                        .catch((error: unknown) =>
                          setNotice(
                            `删除失败：${error instanceof Error ? error.message : String(error)}`,
                          ),
                        )
                    }}
                  >
                    {pendingDelete === spec.id ? labels.confirmDelete : labels.remove}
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
