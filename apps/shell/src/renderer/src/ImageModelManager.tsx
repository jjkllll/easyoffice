import { useEffect, useState } from 'react'
import { localModelsApi, type ImageModelProgress, type ImageModelState } from './local-models-api'
import { llmLabels } from './llm-labels'
import type { TFunc } from './locale'

/**
 * Local image models: download (automatic domestic/foreign route choice), cancel,
 * delete, load into the sd-server runtime, and import a local .gguf. Laid out
 * like the language-model list (same set-voice-* rows and set-btn actions) and
 * shared by Settings › 图片模型 › 本地图片模型 and Settings › 本地模型 › 生图模型.
 * The model-list refresh lives once at the bottom of Settings › 本地模型.
 */
export function ImageModelManager({
  t,
  onModelsChanged,
}: {
  t: TFunc
  /** called when a model is downloaded, imported or removed so sibling controls can refresh */
  onModelsChanged?: () => void
}): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [models, setModels] = useState<ImageModelState[]>([])
  const [progress, setProgress] = useState<ImageModelProgress | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [runtimeAvailable, setRuntimeAvailable] = useState(false)

  const load = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    try {
      const [nextModels, status] = await Promise.all([
        bridge.imageModels(),
        bridge.imageRuntimeStatus(),
      ])
      setModels(nextModels)
      setLoadedId(status.modelId)
      setRuntimeAvailable(status.available)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    void load()
    const bridge = localModelsApi()
    const offModel = bridge?.onImageModelProgress?.((event) => {
      setProgress(event)
      if (event.phase === 'error') setNotice(event.error ?? '模型下载失败')
      if (event.phase === 'done' || event.phase === 'error' || event.phase === 'cancelled') {
        void load()
      }
    })
    const offStatus = bridge?.onImageRuntimeChanged?.(() => void load())
    return () => {
      offModel?.()
      offStatus?.()
    }
  }, [])

  const downloadModel = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setBusy(`download:${modelId}`)
    setNotice(null)
    try {
      setModels(await bridge.downloadImageModel(modelId))
      onModelsChanged?.()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
      await load()
    } finally {
      setBusy(null)
    }
  }

  const importModel = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setBusy('import')
    setNotice(null)
    try {
      setModels(await bridge.importImageModel())
      onModelsChanged?.()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const removeModel = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setConfirming(null)
    setBusy(`remove:${modelId}`)
    setNotice(null)
    try {
      setModels(await bridge.removeImageModel(modelId))
      await load()
      onModelsChanged?.()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const loadModel = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setBusy(`load:${modelId}`)
    setNotice(null)
    try {
      const status = await bridge.startImageRuntime(modelId)
      setLoadedId(status.modelId)
      setRuntimeAvailable(status.available)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
      await load()
    } finally {
      setBusy(null)
    }
  }

  const downloading =
    progress !== null && (progress.phase === 'download' || progress.phase === 'verifying')
  const percent = (received: number, total: number): number | null =>
    total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null

  return (
    <div>
      <div className="set-voice-actions" style={{ justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="set-btn"
          disabled={busy !== null}
          onClick={() => void importModel()}
        >
          {busy === 'import' ? labels.importing : labels.importGguf}
        </button>
      </div>
      {notice && <p className="set-llm-warn">{notice}</p>}
      {models.map((model) => {
        const active = progress?.modelId === model.id ? progress : null
        const busyThis =
          busy === `download:${model.id}` ||
          busy === `remove:${model.id}` ||
          busy === `load:${model.id}`
        const isDownloading =
          active !== null && (active.phase === 'download' || active.phase === 'verifying')
        const isLoaded = loadedId === model.id
        const percentNow = isDownloading ? percent(active.received, active.total) : null
        const statusText = isDownloading
          ? active.phase === 'verifying'
            ? labels.verifying
            : labels.downloading
          : model.installed
            ? labels.installed
            : labels.notInstalled
        const sizeGB = (model.sizeBytes / 1024 ** 3).toFixed(1)
        return (
          <div className="set-voice-row" key={model.id} title={model.note}>
            <div className="set-voice-info">
              <div className="set-voice-name">
                {model.label}
                {isLoaded && <span className="set-voice-badge">{labels.currentModel}</span>}
              </div>
              <div className="set-voice-meta">
                {statusText}
                {percentNow !== null && ` · ${percentNow}%`}
                {` · ${labels.modelSize} ${sizeGB} GB`}
                {!isDownloading && !model.installed && model.filesDone > 0
                  ? ` · ${model.filesDone}/${model.filesTotal}`
                  : ''}
              </div>
              {isDownloading && (
                <div className="set-voice-bar">
                  <span style={{ width: `${percentNow ?? 0}%` }} />
                </div>
              )}
            </div>
            <div className="set-voice-actions">
              {isDownloading ? (
                <button
                  type="button"
                  className="set-btn"
                  onClick={() => void localModelsApi()?.cancelImageModel(model.id)}
                >
                  {labels.cancel}
                </button>
              ) : model.installed ? (
                <>
                  {!isLoaded && (
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busyThis || busy !== null || !runtimeAvailable}
                      onClick={() => void loadModel(model.id)}
                    >
                      {busy === `load:${model.id}` ? labels.start : t('imageModelLoad')}
                    </button>
                  )}
                  {confirming === model.id ? (
                    <button
                      type="button"
                      className="set-btn danger"
                      disabled={busyThis}
                      onClick={() => void removeModel(model.id)}
                    >
                      {labels.confirmDelete}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="set-btn"
                      disabled={busyThis}
                      onClick={() => setConfirming(model.id)}
                    >
                      {labels.remove}
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="set-btn primary"
                  disabled={
                    busyThis || busy !== null || (downloading && active?.modelId !== model.id)
                  }
                  onClick={() => void downloadModel(model.id)}
                >
                  {busy === `download:${model.id}` ? labels.downloading : labels.download}
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
