import { useEffect, useRef, useState } from 'react'
import { Dropdown } from '@easyoffice/ui'
import {
  localModelsApi,
  type ImageModelState,
  type ImageRuntimeStatus,
  type RuntimeFetchProgress,
} from './local-models-api'
import { ImageModelManager } from './ImageModelManager'
import { ImageTestDialog } from './ImageTestDialog'
import { InstallRequirementDialog } from './InstallRequirementDialog'
import { LanModelsControl } from './LanModelsControls'
import { llmLabels } from './llm-labels'
import type {
  AiMediaProviderId,
  AiMediaProviderMeta,
  AiMediaSettings,
  AiSettings,
} from '@easyoffice/ai-provider'
import type { TFunc } from './locale'
import { ProviderLogo } from './provider-logos'

/**
 * Settings › 图片模型: the image-generation API provider (moved here from the
 * old media & search pane) and the local image-model manager. Shaped like the
 * language-model section: one tab per backend kind.
 */
export function AiImageSection({ t }: { t: TFunc }) {
  const [sub, setSub] = useState<'api' | 'local'>(() => {
    try {
      return localStorage.getItem('settings.aiImageSubTab') === 'local' ? 'local' : 'api'
    } catch {
      return 'api'
    }
  })
  const pick = (next: 'api' | 'local') => {
    setSub(next)
    try {
      localStorage.setItem('settings.aiImageSubTab', next)
    } catch {
      // a storage-less window just forgets the choice
    }
  }
  return (
    <div className="set-llm-section">
      <div className="set-subtabs" role="tablist" aria-label={t('setSecAiImage')}>
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'api'}
          className={`set-subtab${sub === 'api' ? ' is-on' : ''}`}
          onClick={() => pick('api')}
        >
          {t('llmTabApi')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sub === 'local'}
          className={`set-subtab${sub === 'local' ? ' is-on' : ''}`}
          onClick={() => pick('local')}
        >
          {t('imageTabLocal')}
        </button>
      </div>
      {sub === 'api' ? <ImageApiPane t={t} /> : <LocalImagePane t={t} />}
    </div>
  )
}

/** Image-generation API: provider → model → key → base URL (shared per vendor). */
function ImageApiPane({ t }: { t: TFunc }) {
  const [catalog] = useState<AiMediaProviderMeta[]>(
    () => window.aiOffice.getAiMediaProviders?.() ?? [],
  )
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  useEffect(() => {
    let alive = true
    const load = () => {
      void window.aiOffice.getAiSettings?.().then((s) => {
        if (!alive || !s) return
        setSettings(s)
        setSaved(false)
      })
    }
    load()
    const off = window.aiOffice.onAiSettingsChanged?.(() => {
      if (!dirtyRef.current) load()
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  if (!settings?.media) return null
  const media: AiMediaSettings = settings.media
  const options = catalog.filter((m) => !!m.imageProtocol)
  const id = media.imageProvider
  const meta = options.find((m) => m.id === id) ?? options[0]
  if (!meta) return null
  const config = media.providers[meta.id] ?? {
    apiKey: '',
    imageModel: meta.defaultImageModel,
    analysisModel: meta.defaultAnalysisModel,
  }
  const touch = () => {
    setDirty(true)
    setSaved(false)
    setResult(null)
  }
  const pickProvider = (next: string) => {
    setSettings({ ...settings, media: { ...media, imageProvider: next as AiMediaProviderId } })
    touch()
  }
  const updateConfig = (patch: Partial<AiMediaSettings['providers'][AiMediaProviderId]>) => {
    setSettings({
      ...settings,
      media: { ...media, providers: { ...media.providers, [meta.id]: { ...config, ...patch } } },
    })
    touch()
  }
  const save = () => {
    void window.aiOffice
      .setAiSettings?.(settings)
      .then(() => {
        setDirty(false)
        setSaved(true)
      })
      .catch((error) => window.alert(error instanceof Error ? error.message : String(error)))
  }
  const test = async () => {
    setTesting(true)
    setResult(null)
    try {
      const outcome = (await window.aiOffice.testAiMediaSettings?.({
        provider: meta.id,
        config,
      })) ?? { ok: true }
      setResult(outcome)
    } catch (error) {
      setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setTesting(false)
    }
  }

  const status = testing
    ? { kind: 'testing' as const, text: t('setAiTesting') }
    : result
      ? result.ok
        ? { kind: 'ok' as const, text: t('setAiTestOk') }
        : { kind: 'err' as const, text: result.error || t('setAiTestFail') }
      : saved
        ? { kind: 'ok' as const, text: t('setAiSaved') }
        : null

  return (
    <>
      <div className="set-pane-head">
        <h3 className="set-pane-title">{t('setSecAiImage')}</h3>
        <div className="set-pane-actions">
          {status && (
            <span
              className={`set-ai-status ${status.kind}`}
              role="status"
              title={status.kind === 'err' ? status.text : undefined}
            >
              {status.text}
            </span>
          )}
          <button className="set-btn" disabled={testing} onClick={() => void test()}>
            {t('setAiTest')}
          </button>
          <button className="set-btn primary" disabled={!dirty} onClick={save}>
            {t('setAiSave')}
          </button>
        </div>
      </div>
      <div className="set-field-desc set-ai-note">{t('setAiSharedKeyHint')}</div>
      <section>
        <div className="set-pane-subhead">
          <h4 className="set-pane-subtitle">{t('setAiCapImage')}</h4>
        </div>
        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label">{t('setAiProvider')}</label>
          </div>
          <Dropdown
            className="set-dd"
            value={meta.id}
            ariaLabel={t('setAiCapImage')}
            options={options.map((c) => ({
              value: c.id,
              label: c.label,
              render: (
                <>
                  <ProviderLogo id={c.id} />
                  {c.label}
                </>
              ),
            }))}
            onPick={pickProvider}
          />
        </div>
        <div className="set-field-desc set-ai-note">
          {meta.id === 'easyoffice' ? t('setAiMediaEasyOfficeHint') : meta.description}
        </div>
        {meta.id !== 'easyoffice' && (
          <>
            <div className="set-field">
              <div className="set-field-text">
                <label className="set-field-label" htmlFor="set-ai-image-model">
                  {t('setAiModelId')}
                </label>
              </div>
              {meta.imageModels.length > 0 ? (
                <Dropdown
                  className="set-dd"
                  value={config.imageModel || meta.defaultImageModel}
                  ariaLabel={t('setAiModelId')}
                  options={meta.imageModels.map((m) => ({ value: m, label: m }))}
                  onPick={(m) => updateConfig({ imageModel: m })}
                />
              ) : (
                <input
                  id="set-ai-image-model"
                  className="set-input"
                  type="text"
                  value={config.imageModel}
                  placeholder="model-id"
                  spellCheck={false}
                  onChange={(e) => updateConfig({ imageModel: e.target.value })}
                />
              )}
            </div>
            <div className="set-field">
              <div className="set-field-text">
                <div className="set-field-stack">
                  <label className="set-field-label" htmlFor="set-ai-image-key">
                    {t('setAiApiKey')}
                  </label>
                  <div className="set-field-desc">{t('setAiKeyHint')}</div>
                </div>
              </div>
              <input
                id="set-ai-image-key"
                className="set-input"
                type="password"
                value={config.apiKey}
                placeholder={meta.keyPlaceholder}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => updateConfig({ apiKey: e.target.value.trim() })}
              />
            </div>
            <div className="set-field">
              <div className="set-field-text">
                <div className="set-field-stack">
                  <label className="set-field-label" htmlFor="set-ai-image-base-url">
                    {t('setAiBaseUrl')}
                  </label>
                  {!meta.needsBaseUrl && (
                    <div className="set-field-desc">{t('setAiBaseUrlHint')}</div>
                  )}
                </div>
              </div>
              <input
                id="set-ai-image-base-url"
                className="set-input"
                type="text"
                value={config.baseUrl ?? ''}
                placeholder={meta.needsBaseUrl ? 'https://…/v1' : meta.defaultBaseUrl}
                spellCheck={false}
                onChange={(e) => updateConfig({ baseUrl: e.target.value.trim() })}
              />
            </div>
          </>
        )}
      </section>
      <section className="set-llm-card">
        <LanModelsControl kind="image" mode="discover" />
      </section>
    </>
  )
}

/**
 * Local image generation: the bundled/downloadable sd-server runtime
 * (Vulkan/CPU detection + start state) and the quantized model manager
 * (download with automatic domestic/foreign source detection, delete, load).
 */
function LocalImagePane({ t }: { t: TFunc }): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [status, setStatus] = useState<ImageRuntimeStatus | null>(null)
  const [busy, setBusy] = useState<'start' | 'stop' | 'runtime' | 'runtime-cuda' | null>(null)
  const [testOpen, setTestOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [requirement, setRequirement] = useState<string | null>(null)
  const [runtimeProgress, setRuntimeProgress] = useState<RuntimeFetchProgress | null>(null)
  const [models, setModels] = useState<ImageModelState[]>([])
  const [defaultModel, setDefaultModel] = useState('')
  const [autoStart, setAutoStart] = useState(false)
  const [savingSetting, setSavingSetting] = useState<'model' | 'auto' | null>(null)

  const load = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge?.imageRuntimeStatus) return
    try {
      const [nextStatus, nextModels, config] = await Promise.all([
        bridge.imageRuntimeStatus(),
        bridge.imageModels(),
        bridge.imageActiveConfig(),
      ])
      setStatus(nextStatus)
      setModels(nextModels)
      setDefaultModel(config.modelId)
      setAutoStart(config.autoStart)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    void load()
    const bridge = localModelsApi()
    const offStatus = bridge?.onImageRuntimeChanged?.(() => void load())
    const offRuntime = bridge?.onImageRuntimeProgress?.((event) => {
      setRuntimeProgress(event)
      if (event.phase === 'error') setNotice(event.error ?? '运行时下载失败')
      if (event.phase === 'done' || event.phase === 'error') void load()
    })
    return () => {
      offStatus?.()
      offRuntime?.()
    }
  }, [])

  const act = async (kind: 'start' | 'stop' | 'runtime' | 'runtime-cuda'): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setBusy(kind)
    setNotice(null)
    try {
      const next =
        kind === 'start'
          ? await bridge.startImageRuntime(selectedDefaultModel || undefined)
          : kind === 'stop'
            ? await bridge.stopImageRuntime()
            : kind === 'runtime'
              ? await bridge.fetchImageRuntime()
              : await bridge.fetchImageRuntime('cuda')
      setStatus(next)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setNotice(message)
      if (kind !== 'stop') setRequirement(message)
      await load()
    } finally {
      setBusy(null)
    }
  }

  const chooseDefaultModel = async (modelId: string): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setSavingSetting('model')
    setNotice(null)
    try {
      const saved = await bridge.setImageDefaultModel(modelId)
      setDefaultModel(saved)
      if (!saved && autoStart) {
        const next = await bridge.setImageAutoStart(false)
        setAutoStart(next)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingSetting(null)
    }
  }

  const toggleAutoStart = async (enabled: boolean): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge) return
    setSavingSetting('auto')
    setNotice(null)
    try {
      setAutoStart(await bridge.setImageAutoStart(enabled))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingSetting(null)
    }
  }

  const installedModels = models.filter((model) => model.installed)
  const selectedDefaultModel = installedModels.some((model) => model.id === defaultModel)
    ? defaultModel
    : ''
  const percent = (received: number, total: number): string =>
    total > 0 ? `${Math.min(100, Math.round((received / total) * 100))}%` : ''
  const backendText = status
    ? status.backend === 'cpu'
      ? labels.cpu
      : `${status.backend === 'cuda' ? 'CUDA' : 'Vulkan'}${status.gpuDevice ? ` · ${status.gpuDevice}` : ''}`
    : '—'
  const runtimeBusy =
    runtimeProgress !== null &&
    (runtimeProgress.phase === 'downloading' ||
      runtimeProgress.phase === 'verifying' ||
      runtimeProgress.phase === 'extracting')

  return (
    <div className="set-llm">
      <div className="set-pane-head">
        <h3 className="set-pane-title">{t('imageTabLocal')}</h3>
        <div className="set-pane-actions">
          <span className={`set-llm-badge${status?.running ? ' ok' : ''}`}>
            {status?.running ? `${labels.running} · :${status.port}` : labels.stopped}
          </span>
          <button
            type="button"
            className="set-llm-btn set-llm-nowrap"
            disabled={busy !== null}
            onClick={() => setTestOpen(true)}
          >
            测试
          </button>
          {status?.running ? (
            <button
              type="button"
              className="set-llm-btn set-llm-nowrap"
              disabled={busy !== null}
              onClick={() => void act('stop')}
            >
              {labels.stop}
            </button>
          ) : (
            <button
              type="button"
              className="set-llm-btn primary set-llm-nowrap"
              disabled={busy !== null || !status?.available}
              onClick={() => void act('start')}
            >
              {labels.start}
            </button>
          )}
        </div>
      </div>
      {notice && <p className="set-llm-warn set-llm-banner">{notice}</p>}

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.runtime}</h3>
          <span className={`set-llm-badge${status?.available ? ' ok' : ''}`}>
            {status?.available
              ? status.version
                ? `sd-server · ${status.version}`
                : 'sd-server'
              : labels.runtimeMissing}
          </span>
          {!status?.available && status?.canDownload && (
            <button
              type="button"
              className="set-llm-btn primary set-llm-nowrap"
              disabled={busy !== null}
              onClick={() => void act('runtime')}
            >
              {busy === 'runtime' ? labels.probing : t('imageRuntimeDownload')}
            </button>
          )}
          {status?.canDownloadCuda && !status.cudaInstalled && (
            <button
              type="button"
              className="set-llm-btn primary set-llm-nowrap"
              disabled={busy !== null || runtimeBusy}
              onClick={() => void act('runtime-cuda')}
            >
              {busy === 'runtime-cuda'
                ? labels.probing
                : `下载 CUDA 运行时（约 ${(status.cudaSizeBytes / 1024 ** 3).toFixed(1)} GB）`}
            </button>
          )}
        </div>
        {runtimeBusy && runtimeProgress && (
          <p className="set-llm-note">
            {runtimeProgress.phase === 'downloading'
              ? `${labels.downloading} ${percent(runtimeProgress.received, runtimeProgress.total)}`
              : runtimeProgress.phase === 'verifying'
                ? labels.verifying
                : labels.extracting}
          </p>
        )}
        {status?.available ? (
          <ul className="set-llm-rows">
            <li className="set-llm-rowitem">
              <div className="set-llm-rowmain">
                <span className="set-llm-rowname">{labels.gpu}</span>
                <span className="set-llm-rowdesc">
                  {status.backend === 'cpu'
                    ? `${labels.cpu}（${status.devices[0]?.description ?? labels.cpu}）`
                    : backendText}
                </span>
              </div>
              <span className="set-llm-rowactions" />
              <span className="set-llm-rowsize">
                {status.backend === 'cpu'
                  ? labels.cpu
                  : status.backend === 'cuda'
                    ? 'CUDA'
                    : 'Vulkan'}
              </span>
            </li>
            <li className="set-llm-rowitem">
              <div className="set-llm-rowmain">
                <span className="set-llm-rowname">{labels.runtime}</span>
                <span className="set-llm-rowdesc" title={status.path}>
                  {status.path}
                </span>
              </div>
              <span className="set-llm-rowactions" />
              <span className="set-llm-rowsize">
                {status.source === 'bundled' ? 'app' : 'userData'}
              </span>
            </li>
            <li className="set-llm-rowitem">
              <div className="set-llm-rowmain">
                <span className="set-llm-rowname">{t('lmKindImage' as never)}</span>
                <span className="set-llm-rowdesc" title={status.modelsDir}>
                  {status.modelId ? `${status.modelId} · ${labels.running}` : status.modelsDir}
                </span>
              </div>
              <span className="set-llm-rowactions" />
              <span className="set-llm-rowsize">{status.modelId ? '✓' : '—'}</span>
            </li>
          </ul>
        ) : (
          <p className="set-llm-note">{t('imageRuntimeHint')}</p>
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{t('lmKindImage' as never)}</h3>
        </div>
        <div className="set-llm-row">
          <span className="set-llm-rowname">{labels.imageDefaultModel}</span>
          <select
            className="set-llm-select"
            aria-label={labels.imageDefaultModel}
            value={selectedDefaultModel}
            disabled={savingSetting !== null}
            onChange={(event) => void chooseDefaultModel(event.target.value)}
          >
            <option value="">
              {installedModels.length === 0
                ? labels.imageDefaultModelNoModels
                : labels.imageDefaultModelNone}
            </option>
            {installedModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
                {model.imported ? '（导入）' : ''}
              </option>
            ))}
          </select>
        </div>
        <p className="set-llm-note">{labels.imageDefaultModelHint}</p>
        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={autoStart}
            disabled={!selectedDefaultModel || savingSetting !== null}
            onChange={(event) => void toggleAutoStart(event.target.checked)}
          />
          <span>{labels.imageAutoStart}</span>
        </label>
        <p className="set-llm-note">
          {selectedDefaultModel ? labels.imageAutoStartHint : labels.imageAutoStartNoModel}
        </p>
        <LanModelsControl kind="image" mode="share" />
        <ImageModelManager t={t} onModelsChanged={() => void load()} />
      </section>
      {testOpen && (
        <ImageTestDialog
          models={models}
          defaultModel={selectedDefaultModel}
          onClose={() => {
            setTestOpen(false)
            void load()
          }}
        />
      )}
      {requirement && (
        <InstallRequirementDialog error={requirement} onClose={() => setRequirement(null)} />
      )}
    </div>
  )
}
