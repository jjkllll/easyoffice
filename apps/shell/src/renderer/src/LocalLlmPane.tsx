import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  LLM_CATALOG,
  budgetFor,
  isValidMirrorBase,
  recommend,
  type DownloadSource,
  type MachineProfile,
  type ModelAssessment,
  type ModelSpec,
  type Recommendation,
  type SourceProbe,
} from '@easyoffice/local-models'
import type { TFunc } from './locale'
import type { AiLocalPriority } from '@easyoffice/ai-provider/browser'
import { DownloadAlert, useDownloadAlert } from './local-models-alert'
import { llmFill, llmLabels } from './llm-labels'
import { ModelRowList } from './LlmModelList'
import { LanModelsControl } from './LanModelsControls'
import { LocalLlmTestDialog } from './LocalLlmTestDialog'

type LocalPriority = AiLocalPriority

/**
 * Whether this platform has a pinned llama.cpp build. Main answers that from the
 * same manifest the downloader uses, so the page never claims "unsupported"
 * while a verified build exists for the platform.
 */

interface ProgressEvent {
  modelId: string
  phase: 'resolving' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error'
  received: number
  total: number
  error?: string
}

interface LocalModelsApi {
  machine(): Promise<MachineProfile>
  reprobe(): Promise<MachineProfile>
  catalog?(): Promise<{ llm: ModelSpec[]; decision: ModelSpec[] }>
  installed(): Promise<
    Array<{ id: string; label: string; sizeGB: number; decisionCapable?: boolean }>
  >
  probeSources(modelId?: string): Promise<SourceProbe>
  download(modelId: string, source?: string, mirrorBase?: string): Promise<{ ok: boolean }>
  cancelDownload(modelId?: string): Promise<void>
  remove(modelId: string): Promise<void>
  onProgress(handler: (event: ProgressEvent) => void): () => void
  runtimeStatus(): Promise<RuntimeStatus>
  setRuntimeConfig(input: { execPath?: string; port?: number }): Promise<RuntimeStatus>
  startRuntime(input: {
    modelId: string
    context?: number
    threads?: number
    gpuLayers?: number
  }): Promise<{
    baseUrl: string
    apiKey: string
    alias: string
    context?: number
    evicted?: 'chat' | 'decision'
  }>
  stopRuntime(role?: 'chat' | 'decision'): Promise<void>
  runtimeLog(): Promise<string[]>
  runtimeInfo(): Promise<{
    available: boolean
    url: string
    sizeHint: string
    installed: boolean
    cuda?: { supported: boolean; available: boolean; installed: boolean; sizeBytes: number }
  }>
  fetchRuntime(variant?: 'cuda'): Promise<{ ok: boolean; path?: string; error?: string }>
  pickRuntime(): Promise<{ ok: boolean; path: string }>
  autoStart(): Promise<boolean>
  setAutoStart(enabled: boolean): Promise<boolean>
  parallel(): Promise<number>
  setParallel(slots: number): Promise<number>
  onRuntimeProgress(
    handler: (event: { phase: string; received: number; total: number; error?: string }) => void,
  ): () => void
  measured(): Promise<Record<string, number>>
  active(): Promise<string>
  setActive(modelId: string): Promise<string>
  endpoint(): Promise<{ baseUrl: string; apiKey: string; model: string; running: boolean }>
  test(input: {
    modelId: string
    context?: number
    role?: 'chat' | 'decision'
    message?: string
  }): Promise<{
    ok: boolean
    stages: Array<{ stage: 'runtime' | 'connect' | 'chat'; ok: boolean; detail: string }>
    reply?: string
  }>
  openModels(): Promise<void>
}

interface RuntimeStatus {
  source: 'bundled' | 'custom' | 'missing'
  path: string
  version: string | null
  running: boolean
  roles?: Array<'chat' | 'decision'>
  port: number
  modelId: string | null
  logTail: string[]
}

function api(): LocalModelsApi | undefined {
  return (globalThis as { localModels?: LocalModelsApi }).localModels
}

/**
 * Settings › 大语言模型 › 本地模型.
 *
 * Machine profile and the recommendation made from it, the download source
 * with a reachability test, and weight download with live progress. Running the
 * model (runtime, ports, endpoint declaration) arrives in the next phase.
 */
export function LocalLlmPane({ t }: { t: TFunc }): React.JSX.Element {
  const labels = llmLabels(document.documentElement.lang)
  const [platform, setPlatform] = useState<string>('')
  const [runtimeInfo, setRuntimeInfo] = useState<{
    available: boolean
    cuda?: { supported: boolean; available: boolean; installed: boolean; sizeBytes: number }
  } | null>(null)
  const [machine, setMachine] = useState<MachineProfile | null>(null)
  const [llmCatalog, setLlmCatalog] = useState<readonly ModelSpec[]>(LLM_CATALOG)
  const [probing, setProbing] = useState(false)
  const [installed, setInstalled] = useState<
    Array<{ id: string; label: string; sizeGB: number; decisionCapable?: boolean }>
  >([])
  const [activeModelId, setActiveModelId] = useState('')
  const [runtimeModelId, setRuntimeModelId] = useState('')
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [source, setSource] = useState<DownloadSource>('auto')
  const [mirrorBase, setMirrorBase] = useState('')
  const [probeResult, setProbeResult] = useState<SourceProbe | null>(null)
  const [testing, setTesting] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const failure = useDownloadAlert()
  const [notice, setNotice] = useState<string | null>(null)
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null)
  const [priority, setPriority] = useState<LocalPriority>('local-first')
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [measured, setMeasured] = useState<Record<string, number>>({})
  const [execPath, setExecPath] = useState('')
  const [autoStart, setAutoStartEnabled] = useState(false)
  const [parallel, setParallelState] = useState(2)
  const [parallelBusy, setParallelBusy] = useState(false)
  const [testOpen, setTestOpen] = useState(false)
  const [fetching, setFetching] = useState<{
    received: number
    total: number
    phase: string
  } | null>(null)

  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase()
    setPlatform(ua.includes('windows') ? 'win32' : ua.includes('mac') ? 'darwin' : 'linux')
  }, [])
  const support = runtimeInfo?.available ? 'full' : 'planned'

  const load = useCallback(async (reprobe = false): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setProbing(true)
    try {
      setMachine(reprobe ? await bridge.reprobe() : await bridge.machine())
      setInstalled(await bridge.installed())
      setActiveModelId(await bridge.active())
      setRuntime(await bridge.runtimeStatus())
      setRuntimeInfo(await bridge.runtimeInfo())
      setMeasured(await bridge.measured())
      setParallelState(await bridge.parallel())
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void window.aiOffice?.getAiSettings?.().then((settings) => {
      const local = settings?.localLlm
      if (local?.priority) setPriority(local.priority)
      if (local?.downloadSource) setSource(local.downloadSource as DownloadSource)
      if (local?.mirrorBase) setMirrorBase(local.mirrorBase)
      setDirty(false)
      setSaved(false)
    })
  }, [])

  // the checkbox reads what is saved: it used to start unchecked every time the
  // pane was opened, so a saved "on" looked like it had never been stored
  useEffect(() => {
    const bridge = api()
    if (!bridge) return
    let alive = true
    void bridge.autoStart().then((saved) => {
      if (alive) setAutoStartEnabled(saved)
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, failure])

  useEffect(() => {
    const bridge = api()
    if (!bridge) return
    return bridge.onRuntimeProgress((event) => {
      setFetching({ received: event.received, total: event.total, phase: event.phase })
      if (event.phase === 'done') {
        setNotice(null)
        void load()
        setFetching(null)
      } else if (event.phase === 'error') {
        setNotice(event.error ?? 'runtime download failed')
        setFetching(null)
      }
    })
  }, [load, failure])

  useEffect(() => {
    const bridge = api()
    if (!bridge) return
    return bridge.onProgress((event) => {
      setProgress(event)
      if (event.phase === 'done') {
        setNotice(null)
        // first download becomes the managed model, so the list is never "nothing selected"
        void bridge
          .active()
          .then((current) => (current ? undefined : bridge.setActive(event.modelId)))
        void load()
      } else if (event.phase === 'error') {
        failure.onEvent(event)
      }
    })
  }, [load, failure])

  const changeParallel = async (value: number): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setParallelBusy(true)
    setNotice(null)
    try {
      setParallelState(await bridge.setParallel(value))
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
      try {
        setParallelState(await bridge.parallel())
      } catch {
        // keep the last shown value
      }
    } finally {
      setParallelBusy(false)
    }
  }

  const touch = (): void => {
    setDirty(true)
    setSaved(false)
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setNotice(null)
    try {
      const office = window.aiOffice
      if (!office?.getAiSettings || !office.setAiSettings) {
        throw new Error('当前窗口无法保存设置（宿主不可用）')
      }
      if (source === 'mirror' && !isValidMirrorBase(mirrorBase)) {
        throw new Error('请填写有效的自定义镜像地址（http/https URL，不带账号或查询参数）')
      }
      const settings = await office.getAiSettings()
      await office.setAiSettings({
        ...settings,
        localLlm: {
          ...settings.localLlm,
          priority,
          downloadSource: source,
          mirrorBase: mirrorBase.trim(),
        },
      })
      const bridge = api()
      if (bridge) {
        await bridge.setAutoStart(autoStart)
        const path = execPath.trim()
        if (path) await bridge.setRuntimeConfig({ execPath: path })
        setRuntime(await bridge.runtimeStatus())
      }
      setDirty(false)
      setSaved(true)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const bridge = api()
    if (!bridge?.catalog) return
    void bridge
      .catalog()
      .then((catalog) => setLlmCatalog(catalog.llm))
      .catch(() => {
        // the built-in catalogue stays when the local cache is unreadable
      })
  }, [])

  const rec: Recommendation | null = useMemo(
    () => (machine ? recommend(machine, llmCatalog, measured) : null),
    [machine, llmCatalog, measured],
  )
  const budget = useMemo(() => (machine ? budgetFor(machine) : null), [machine])
  const installedChatModels = useMemo(
    () => installed.filter((entry) => entry.decisionCapable !== true),
    [installed],
  )
  const chatRunning = runtime?.roles ? runtime.roles.includes('chat') : runtime?.running === true

  useEffect(() => {
    if (installedChatModels.some((entry) => entry.id === runtimeModelId)) return
    const next =
      installedChatModels.find((entry) => entry.id === activeModelId)?.id ??
      installedChatModels[0]?.id ??
      ''
    setRuntimeModelId(next)
  }, [activeModelId, installedChatModels, runtimeModelId])

  const isInstalled = (id: string): boolean => installed.some((entry) => entry.id === id)
  const downloading =
    progress &&
    progress.phase !== 'done' &&
    progress.phase !== 'error' &&
    progress.phase !== 'cancelled'
      ? progress
      : null

  /** Start an installed model from the runtime card (it also becomes managed). */
  const startModel = async (modelId: string): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setNotice(null)
    setStarting(true)
    try {
      const started = await bridge.startRuntime({ modelId })
      await bridge.setActive(modelId)
      setActiveModelId(modelId)
      // main writes the endpoint on start, so pickers see it; this is the fallback
      void started
      setRuntime(await bridge.runtimeStatus())
      if (started.evicted === 'decision') {
        setNotice('已停止自动启动的决策模型以释放内存，本地模型已启动。')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setStarting(false)
    }
  }

  const stopModel = async (): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setNotice(null)
    setStopping(true)
    try {
      await bridge.stopRuntime('chat')
      setRuntime(await bridge.runtimeStatus())
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setStopping(false)
    }
  }

  const testSources = async (): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setTesting(true)
    try {
      setProbeResult(await bridge.probeSources())
    } finally {
      setTesting(false)
    }
  }

  const fetchRuntime = async (variant?: 'cuda'): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setNotice(null)
    try {
      const result = await bridge.fetchRuntime(variant)
      if (!result.ok) setNotice(result.error ?? 'runtime download failed')
      else await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="set-llm">
      <div className="set-pane-head">
        <h3 className="set-pane-title">{t('llmTabLocal')}</h3>
        <div className="set-pane-actions">
          {saved && !dirty && <span className="set-llm-primary-meta">{t('setAiSaved')}</span>}
          <button
            type="button"
            className="set-btn primary"
            disabled={!dirty || saving}
            onClick={() => void save()}
          >
            {t('setAiSave')}
          </button>
        </div>
      </div>
      {failure.alert && (
        <DownloadAlert
          alert={failure.alert}
          onDismiss={failure.dismiss}
          onChangeFolder={() => {
            failure.dismiss()
            void (
              api() as unknown as {
                pickModelsDir?: () => Promise<{ ok: boolean }>
              }
            )
              ?.pickModelsDir?.()
              .then((result: { ok: boolean; oldModels?: number; oldRoot?: string } | undefined) => {
                if (!result?.ok) return
                void load()
                if ((result.oldModels ?? 0) > 0) {
                  setNotice(
                    `模型目录已更改；旧目录还有 ${result.oldModels} 个模型未自动迁移${result.oldRoot ? `（${result.oldRoot}）` : ''}，请从旧目录复制过来或重新下载。`,
                  )
                }
              })
          }}
        />
      )}
      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.machine}</h3>
          <span className={`set-llm-badge${support === 'full' ? ' ok' : ''}`}>
            {support === 'full' ? platform : labels.comingSoon}
          </span>
          <button
            type="button"
            className="set-llm-btn"
            disabled={probing}
            onClick={() => void load(true)}
          >
            {probing ? labels.probing : labels.reprobe}
          </button>
        </div>
        {support === 'planned' && <p className="set-llm-warn">{t('llmPlatformUnsupported')}</p>}

        {machine ? (
          <dl className="set-llm-spec">
            <dt>{labels.cpu}</dt>
            <dd>
              {machine.cpu.model} · {machine.cpu.logicalCores} {labels.threads}
            </dd>
            <dt>{labels.memory}</dt>
            <dd>{machine.memoryGB} GB</dd>
            <dt>{labels.gpu}</dt>
            <dd>
              {machine.gpus.length === 0
                ? labels.noGpu
                : machine.gpus
                    .map(
                      (gpu) =>
                        `${gpu.name}${gpu.memoryGB > 0 ? ` · ${gpu.memoryGB} GB` : ` · ${labels.vramUnknown}`}${gpu.unified ? `（${labels.unified}）` : ''}`,
                    )
                    .join('；')}
            </dd>
            <dt>{labels.modelDisk}</dt>
            <dd>
              {machine.diskFreeGB === undefined
                ? labels.unknown
                : `${machine.diskFreeGB} GB ${labels.free}`}
            </dd>
            {budget && (
              <>
                <dt>{labels.budget}</dt>
                <dd>
                  {budget.availableGB} GB ·{' '}
                  {budget.mode === 'vram'
                    ? labels.modeVram
                    : budget.mode === 'unified'
                      ? labels.modeUnified
                      : budget.mode === 'hybrid'
                        ? labels.modeHybrid
                        : labels.modeCpu}
                </dd>
              </>
            )}
          </dl>
        ) : (
          <p className="set-llm-note">{labels.probing}</p>
        )}

        {/* the recommendation belongs to the machine card: it is a statement about
            this hardware, and its numbers come from the budget right above */}
        <p className="set-llm-subhead">{labels.recommend}</p>
        {rec?.primary ? (
          <>
            <p className="set-llm-primary">
              <strong>{rec.primary.spec.label}</strong>
              <span className="set-llm-badge ok">{labels.recommended}</span>
              <span className="set-llm-primary-meta">
                {llmFill(labels.aboutTok, { n: rec.primary.estimatedTokPerSec })} ·{' '}
                {speedLabel(rec.primary.speedClass, labels)} ·{' '}
                {llmFill(labels.needs, { n: rec.primary.budgetGB })}
              </span>
              {isInstalled(rec.primary.spec.id) && (
                <span className="set-llm-badge ok">{labels.installed}</span>
              )}
            </p>
            <p className="set-llm-note">
              {labels.reasonPrefix}
              {rec.primary.reasons.map((reason) => labels.reason[reason] ?? reason).join('；')}
            </p>
          </>
        ) : (
          <p className="set-llm-warn">
            {llmFill(labels.cannotRun, { n: budget?.availableGB ?? '?' })}
          </p>
        )}

        {downloading && (
          <ProgressBar
            event={downloading}
            labels={labels}
            onCancel={() => void api()?.cancelDownload(downloading.modelId)}
          />
        )}
        {notice && <p className="set-llm-warn">{notice}</p>}

        {rec && rec.alternatives.length > 0 && (
          <AssessmentList
            title={labels.alternatives}
            items={rec.alternatives}
            labels={labels}
            installed={installed}
          />
        )}
        {rec && rec.rejected.length > 0 && (
          <details className="set-llm-fold">
            <summary>
              {labels.rejected}（{rec.rejected.length}）
            </summary>
            <AssessmentList title="" items={rec.rejected} labels={labels} installed={installed} />
          </details>
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.source}</h3>
          <button
            type="button"
            className="set-llm-btn"
            disabled={testing}
            onClick={() => void testSources()}
          >
            {testing ? labels.testing : labels.testSources}
          </button>
        </div>
        <div className="set-llm-row">
          <select
            className="set-llm-select"
            value={source}
            onChange={(event) => {
              setSource(event.target.value as DownloadSource)
              touch()
            }}
          >
            <option value="auto">{labels.sourceAuto}</option>
            <option value="modelscope">{labels.sourceModelscope}</option>
            <option value="huggingface">{labels.sourceHuggingface}</option>
            <option value="mirror">{labels.sourceMirror}</option>
          </select>
          {source === 'mirror' && (
            <input
              className="set-llm-input"
              placeholder="https://…"
              value={mirrorBase}
              onChange={(event) => {
                setMirrorBase(event.target.value)
                touch()
              }}
            />
          )}
        </div>
        {probeResult && (
          <p className="set-llm-note">
            {probeResult.modelscope === null
              ? llmFill(labels.unreachable, { source: labels.sourceModelscope })
              : llmFill(labels.reachable, {
                  source: labels.sourceModelscope,
                  n: probeResult.modelscope,
                })}
            {' · '}
            {probeResult.huggingface === null
              ? llmFill(labels.unreachable, { source: labels.sourceHuggingface })
              : llmFill(labels.reachable, {
                  source: labels.sourceHuggingface,
                  n: probeResult.huggingface,
                })}
          </p>
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.runtime}</h3>
          <span className={`set-llm-badge${chatRunning ? ' ok' : ''}`}>
            {starting
              ? labels.starting
              : stopping
                ? labels.stopping
                : chatRunning
                  ? labels.running
                  : runtime?.source === 'missing'
                    ? labels.runtimeMissing
                    : labels.stopped}
          </span>
          {runtime?.version && <span className="set-llm-primary-meta">{runtime.version}</span>}
        </div>
        {runtime?.source === 'missing' && (
          <div className="set-llm-row">
            {fetching ? (
              <>
                <span className="set-llm-progress-track">
                  <span
                    className="set-llm-progress-fill"
                    style={{
                      width: `${fetching.total > 0 ? Math.round((fetching.received / fetching.total) * 100) : 0}%`,
                    }}
                  />
                </span>
                <span className="set-llm-progress-text">
                  {fetching.phase === 'verifying'
                    ? labels.verifying
                    : fetching.phase === 'extracting'
                      ? labels.extracting
                      : `${labels.downloading} ${(fetching.received / 1024 ** 2).toFixed(1)} MB`}
                </span>
              </>
            ) : (
              <button
                type="button"
                className="set-llm-btn primary"
                onClick={() => void fetchRuntime()}
              >
                {labels.downloadRuntime}
              </button>
            )}
          </div>
        )}
        {runtimeInfo?.cuda?.supported && runtimeInfo.cuda.available && (
          <div className="set-llm-row">
            {runtimeInfo.cuda.installed ? (
              <span className="set-llm-rowdesc">
                NVIDIA CUDA 运行时已下载，启动本地模型时将优先使用。
              </span>
            ) : fetching && runtime?.source !== 'missing' ? (
              <>
                <span className="set-llm-progress-track">
                  <span
                    className="set-llm-progress-fill"
                    style={{
                      width: `${fetching.total > 0 ? Math.round((fetching.received / fetching.total) * 100) : 0}%`,
                    }}
                  />
                </span>
                <span className="set-llm-progress-text">
                  {fetching.phase === 'verifying'
                    ? labels.verifying
                    : fetching.phase === 'extracting'
                      ? labels.extracting
                      : `${labels.downloading} ${(fetching.received / 1024 ** 2).toFixed(1)} MB`}
                </span>
              </>
            ) : (
              <button
                type="button"
                className="set-llm-btn primary"
                disabled={fetching !== null}
                onClick={() => void fetchRuntime('cuda')}
              >
                下载 NVIDIA CUDA 运行时（约 {(runtimeInfo.cuda.sizeBytes / 1024 ** 3).toFixed(1)}{' '}
                GB）
              </button>
            )}
          </div>
        )}
        <div className="set-llm-row">
          <input
            className="set-llm-input"
            placeholder={runtime?.path || labels.runtimeHint}
            value={execPath}
            onChange={(event) => {
              setExecPath(event.target.value)
              touch()
            }}
          />
          <button
            type="button"
            className="set-llm-btn"
            onClick={() =>
              void api()
                ?.pickRuntime()
                .then((result) => {
                  if (result.ok) {
                    setExecPath(result.path)
                    setNotice(null)
                    return load()
                  }
                })
            }
          >
            {labels.chooseFile}
          </button>
          <button
            type="button"
            className="set-llm-btn"
            onClick={() =>
              void api()
                ?.setRuntimeConfig({ execPath })
                .then((status) => {
                  setRuntime(status)
                  setNotice(null)
                })
                .catch((error: unknown) =>
                  setNotice(error instanceof Error ? error.message : String(error)),
                )
            }
          >
            {labels.detect}
          </button>
          <button type="button" className="set-llm-btn" onClick={() => void api()?.openModels()}>
            {labels.modelsFolder}
          </button>
        </div>
        {runtime?.source === 'missing' && (
          <p className="set-llm-warn">{labels.runtimeMissingHint}</p>
        )}
        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(event) => {
              setAutoStartEnabled(event.target.checked)
              touch()
            }}
          />
          <span>{labels.autoStart}</span>
        </label>
        <p className="set-llm-note">{labels.autoStartHint}</p>

        <LanModelsControl kind="llm" mode="share" />

        <div className="set-llm-row">
          <span className="set-llm-rowname">{labels.parallelSlots}</span>
          <select
            className="set-llm-select"
            aria-label={labels.parallelSlots}
            value={parallel}
            disabled={parallelBusy || starting || stopping}
            onChange={(event) => void changeParallel(Number(event.target.value))}
          >
            {[1, 2, 3, 4, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? labels.parallelSerial : llmFill(labels.parallelWays, { n })}
              </option>
            ))}
          </select>
        </div>
        <p className="set-llm-note">{labels.parallelHint}</p>

        <div className="set-llm-row">
          <select
            className="set-llm-select"
            aria-label={labels.installedModels}
            value={runtimeModelId}
            disabled={starting || stopping}
            onChange={(event) => {
              setRuntimeModelId(event.target.value)
            }}
          >
            {installedChatModels.length === 0 ? (
              <option value="">{labels.noInstalled}</option>
            ) : (
              installedChatModels.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} · {llmFill(labels.downloadSize, { n: entry.sizeGB })}
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            className="set-llm-btn primary"
            disabled={!runtimeModelId || chatRunning || starting || stopping}
            onClick={() => void startModel(runtimeModelId)}
          >
            {starting && <span className="set-ai-spin" aria-hidden="true" />}
            {starting ? labels.starting : labels.start}
          </button>
          <button
            type="button"
            className="set-llm-btn"
            disabled={!chatRunning || stopping || starting}
            onClick={() => void stopModel()}
          >
            {stopping && <span className="set-ai-spin" aria-hidden="true" />}
            {stopping ? labels.stopping : labels.stop}
          </button>
          <button
            type="button"
            className="set-llm-btn"
            disabled={!runtimeModelId || starting || stopping}
            onClick={() => setTestOpen(true)}
          >
            {labels.test}
          </button>
        </div>
        {runtime?.logTail && runtime.logTail.length > 0 && (
          <details className="set-llm-fold">
            <summary>{labels.logs}</summary>
            <pre className="set-llm-log">{runtime.logTail.join('\n')}</pre>
          </details>
        )}
        {notice && <p className="set-llm-warn">{notice}</p>}
        {testOpen && runtimeModelId && (
          <LocalLlmTestDialog
            modelId={runtimeModelId}
            onClose={() => {
              setTestOpen(false)
              void load()
            }}
          />
        )}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.installedModels}</h3>
        </div>
        <ModelRowList catalog={llmCatalog} role="chat" scrollable />
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.priority}</h3>
        </div>
        <div className="set-llm-row">
          <select
            className="set-llm-select"
            value={priority}
            onChange={(event) => {
              setPriority(event.target.value as LocalPriority)
              touch()
            }}
          >
            <option value="cloud-only">{labels.priorityCloudOnly}</option>
            <option value="cloud-first">{labels.priorityCloudFirst}</option>
            <option value="local-first">{labels.priorityLocalFirst}</option>
            <option value="local-only">{labels.priorityLocalOnly}</option>
          </select>
        </div>
        <p className="set-llm-note">{labels.priorityHint[priority] ?? labels.priorityNote}</p>
      </section>
    </div>
  )
}

function speedLabel(speed: string, labels: ReturnType<typeof llmLabels>): string {
  if (speed === 'fast') return labels.speedFast
  if (speed === 'usable') return labels.speedUsable
  if (speed === 'slow') return labels.speedSlow
  return labels.speedUnusable
}

function verdictLabel(verdict: string, labels: ReturnType<typeof llmLabels>): string {
  if (verdict === 'fits') return labels.verdictFits
  if (verdict === 'partial') return labels.verdictPartial
  return labels.verdictTooBig
}

function ProgressBar({
  event,
  labels,
  onCancel,
}: {
  event: ProgressEvent
  labels: ReturnType<typeof llmLabels>
  onCancel(): void
}): React.JSX.Element {
  const pct = event.total > 0 ? Math.min(100, Math.round((event.received / event.total) * 100)) : 0
  const phase =
    event.phase === 'verifying'
      ? labels.verifying
      : event.phase === 'resolving'
        ? labels.downloading
        : labels.downloading
  return (
    <div className="set-llm-progress">
      <span className="set-llm-progress-text">
        {phase} {pct > 0 ? `${pct}%` : ''} ·{' '}
        {llmFill(labels.downloadSize, { n: (event.received / 1024 ** 3).toFixed(1) })}
        {event.total > 0 ? ` / ${(event.total / 1024 ** 3).toFixed(1)} GB` : ''}
      </span>
      <span className="set-llm-progress-track">
        <span className="set-llm-progress-fill" style={{ width: `${pct}%` }} />
      </span>
      <button type="button" className="set-llm-btn" onClick={onCancel}>
        {labels.cancel}
      </button>
    </div>
  )
}

function AssessmentList({
  title,
  items,
  labels,
  installed,
}: {
  title: string
  items: readonly ModelAssessment[]
  labels: ReturnType<typeof llmLabels>
  installed: Array<{ id: string }>
}): React.JSX.Element {
  return (
    <>
      {title && <p className="set-llm-subhead">{title}</p>}
      <ul className="set-llm-models">
        {items.map((item) => {
          const done = installed.some((entry) => entry.id === item.spec.id)
          return (
            <li key={item.spec.id} className="set-llm-model">
              <span className="set-llm-model-name">{item.spec.label}</span>
              <span className="set-llm-model-speed">
                {llmFill(labels.aboutTok, { n: item.estimatedTokPerSec })} ·{' '}
                {speedLabel(item.speedClass, labels)}
              </span>
              <span className="set-llm-model-verdict">
                {verdictLabel(item.verdict, labels)} · {item.budgetGB} GB
              </span>
              {/* no download here: the recommendation explains the machine, the
                  list below is where models are fetched */}
              {done && <span className="set-llm-badge ok">{labels.installed}</span>}
            </li>
          )
        })}
      </ul>
    </>
  )
}
