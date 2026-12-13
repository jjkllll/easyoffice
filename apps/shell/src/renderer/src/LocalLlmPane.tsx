import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  LLM_CATALOG,
  budgetFor,
  recommend,
  type DownloadSource,
  type MachineProfile,
  type ModelAssessment,
  type Recommendation,
  type SourceProbe,
} from '../../../../../packages/local-models/src'
import type { TFunc } from './locale'
import { upsertCustomEndpoint } from '@easyoffice/ai-provider/browser'
import type { AiLocalPriority } from '@easyoffice/ai-provider/browser'
import { llmFill, llmLabels } from './llm-labels'

type LocalPriority = AiLocalPriority

/** The endpoint this page owns in ai-settings.json. */
const LOCAL_ENDPOINT_ID = 'local-llama'

/** Which platform gets a built-in runtime first. Other two keep their seams. */
const PLATFORM_SUPPORT: Record<string, 'full' | 'planned'> = {
  win32: 'full',
  darwin: 'planned',
  linux: 'planned',
}

const KINDS = [
  { id: 'llm', label: 'LLM', port: 18321 },
  { id: 'asr', label: 'Speech', port: 18322 },
  { id: 'matting', label: 'Cutout', port: 18323 },
  { id: 'image', label: 'Image', port: 18324 },
] as const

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
  installed(): Promise<Array<{ id: string; label: string; sizeGB: number }>>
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
  }): Promise<{ baseUrl: string; apiKey: string; alias: string }>
  stopRuntime(): Promise<void>
  runtimeLog(): Promise<string[]>
  measured(): Promise<Record<string, number>>
  active(): Promise<string>
  setActive(modelId: string): Promise<string>
  endpoint(): Promise<{ baseUrl: string; apiKey: string; model: string; running: boolean }>
  test(input: { modelId: string; context?: number }): Promise<{
    ok: boolean
    stages: Array<{ stage: 'runtime' | 'connect' | 'chat'; ok: boolean; detail: string }>
  }>
  openModels(): Promise<void>
}

interface RuntimeStatus {
  source: 'bundled' | 'custom' | 'missing'
  path: string
  version: string | null
  running: boolean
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
  const [machine, setMachine] = useState<MachineProfile | null>(null)
  const [probing, setProbing] = useState(false)
  const [installed, setInstalled] = useState<Array<{ id: string; label: string; sizeGB: number }>>(
    [],
  )
  const [source, setSource] = useState<DownloadSource>('auto')
  const [mirrorBase, setMirrorBase] = useState('')
  const [probeResult, setProbeResult] = useState<SourceProbe | null>(null)
  const [testing, setTesting] = useState(false)
  const [progress, setProgress] = useState<ProgressEvent | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null)
  const [priority, setPriority] = useState<LocalPriority>('local-first')
  const [measured, setMeasured] = useState<Record<string, number>>({})
  const [activeId, setActiveId] = useState('')
  const [execPath, setExecPath] = useState('')
  const [testingRuntime, setTestingRuntime] = useState(false)
  const [testResult, setTestResult] = useState<Array<{
    stage: 'runtime' | 'connect' | 'chat'
    ok: boolean
    detail: string
  }> | null>(null)

  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase()
    setPlatform(ua.includes('windows') ? 'win32' : ua.includes('mac') ? 'darwin' : 'linux')
  }, [])
  const support = PLATFORM_SUPPORT[platform] ?? 'planned'

  const load = useCallback(async (reprobe = false): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setProbing(true)
    try {
      setMachine(reprobe ? await bridge.reprobe() : await bridge.machine())
      setInstalled(await bridge.installed())
      setRuntime(await bridge.runtimeStatus())
      setMeasured(await bridge.measured())
      setActiveId(await bridge.active())
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void window.aiOffice?.getAiSettings?.().then((settings) => {
      if (settings?.localLlm?.priority) setPriority(settings.localLlm.priority)
    })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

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
        setNotice(event.error ?? 'download failed')
      }
    })
  }, [load])

  const rec: Recommendation | null = useMemo(
    () => (machine ? recommend(machine, LLM_CATALOG, measured) : null),
    [machine, measured],
  )
  const budget = useMemo(() => (machine ? budgetFor(machine) : null), [machine])
  const isInstalled = (id: string): boolean => installed.some((entry) => entry.id === id)
  const downloading =
    progress &&
    progress.phase !== 'done' &&
    progress.phase !== 'error' &&
    progress.phase !== 'cancelled'
      ? progress
      : null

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

  const download = async (modelId: string): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setNotice(null)
    try {
      await bridge.download(modelId, source, mirrorBase)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const runTest = async (modelId: string): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setTestingRuntime(true)
    setTestResult(null)
    try {
      const result = await bridge.test({ modelId, context: 16_384 })
      setTestResult(result.stages)
      setRuntime(await bridge.runtimeStatus())
    } catch (error) {
      setTestResult([
        {
          stage: 'runtime',
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        },
      ])
    } finally {
      setTestingRuntime(false)
    }
  }

  const markActive = async (modelId: string): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setActiveId(await bridge.setActive(modelId))
  }

  /** Start an installed model; it also becomes the active one. */
  const startModel = async (modelId: string): Promise<void> => {
    const bridge = api()
    if (!bridge) return
    setNotice(null)
    try {
      await bridge.startRuntime({ modelId, context: 16_384 })
      setActiveId(await bridge.setActive(modelId))
      setRuntime(await bridge.runtimeStatus())
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const applyLocalModel = async (modelId: string): Promise<void> => {
    const bridge = api()
    const office = window.aiOffice
    if (!bridge || !office?.getAiSettings || !office.setAiSettings) return
    setNotice(null)
    try {
      const info = await bridge.endpoint()
      const settings = await office.getAiSettings()
      // the endpoint carries the three declarations a local server needs;
      // without them a screenshot or a large max_tokens turns into a 400
      const next = upsertCustomEndpoint(
        settings,
        {
          id: LOCAL_ENDPOINT_ID,
          name: 'Local model (llama.cpp)',
          baseUrl: info.baseUrl,
          apiKey: info.apiKey,
          model: modelId,
          api: 'openai-compatible',
          idleTimeoutMs: 120_000,
          compat: { vision: false },
          modelProfiles: [{ id: modelId, contextWindow: 16_384, maxTokens: 4_096, vision: false }],
          models: [modelId],
        },
        true,
      )
      await office.setAiSettings({ ...next, provider: 'custom' })
      setNotice('已写入模型端点并设为当前模型（如未生效请重新打开对话面板）。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="set-llm">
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
            onChange={(event) => setSource(event.target.value as DownloadSource)}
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
              onChange={(event) => setMirrorBase(event.target.value)}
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
          <span className={`set-llm-badge${runtime?.running ? ' ok' : ''}`}>
            {runtime?.running
              ? labels.running
              : runtime?.source === 'missing'
                ? labels.runtimeMissing
                : labels.stopped}
          </span>
          {runtime?.version && <span className="set-llm-primary-meta">{runtime.version}</span>}
          <button
            type="button"
            className="set-llm-btn"
            disabled={!runtime?.running}
            onClick={() =>
              void api()
                ?.stopRuntime()
                .then(() => void load())
            }
          >
            {labels.stop}
          </button>
        </div>
        <div className="set-llm-row">
          <input
            className="set-llm-input"
            placeholder={runtime?.path || labels.runtimeHint}
            value={execPath}
            onChange={(event) => setExecPath(event.target.value)}
          />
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

        {rec?.primary && (
          <div className="set-llm-row">
            <button
              type="button"
              className="set-llm-btn primary"
              disabled={!isInstalled(rec.primary.spec.id) || runtime?.running === true}
              onClick={() => void startModel(rec.primary!.spec.id)}
            >
              {labels.start}
            </button>
            <button
              type="button"
              className="set-llm-btn"
              disabled={testingRuntime || !isInstalled(rec.primary.spec.id)}
              onClick={() => void runTest(rec.primary!.spec.id)}
            >
              {testingRuntime ? labels.testing : labels.test}
            </button>
            <button
              type="button"
              className="set-llm-btn"
              disabled={!runtime?.running}
              onClick={() => void applyLocalModel(rec.primary!.spec.id)}
            >
              {labels.useLocal}
            </button>
          </div>
        )}

        {testResult && (
          <ul className="set-llm-models">
            {testResult.map((stage) => (
              <li key={stage.stage} className="set-llm-model">
                <span className="set-llm-model-name">
                  {stage.stage === 'runtime'
                    ? labels.stageRuntime
                    : stage.stage === 'connect'
                      ? labels.stageConnect
                      : labels.stageChat}
                </span>
                <span className={`set-llm-badge${stage.ok ? ' ok' : ''}`}>
                  {stage.ok ? '✓' : '✗'}
                </span>
                <span className="set-llm-model-verdict">{stage.detail}</span>
              </li>
            ))}
          </ul>
        )}
        {runtime?.logTail && runtime.logTail.length > 0 && (
          <details className="set-llm-fold">
            <summary>{labels.logs}</summary>
            <pre className="set-llm-log">{runtime.logTail.join('\n')}</pre>
          </details>
        )}
        {notice && <p className="set-llm-warn">{notice}</p>}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.installedModels}</h3>
          <span className="set-llm-badge">{installed.length}</span>
        </div>
        {installed.length === 0 ? (
          <p className="set-llm-note">{labels.noInstalled}</p>
        ) : (
          <ul className="set-llm-models">
            {installed.map((entry) => {
              const running = runtime?.running === true && runtime.modelId === entry.id
              return (
                <li key={entry.id} className="set-llm-model">
                  <button
                    type="button"
                    className={`set-llm-radio${activeId === entry.id ? ' on' : ''}`}
                    aria-pressed={activeId === entry.id}
                    title={labels.setActiveHint}
                    onClick={() => void markActive(entry.id)}
                  >
                    {activeId === entry.id ? '●' : '○'}
                  </button>
                  <span className="set-llm-model-name">
                    {entry.label}
                    {running && <span className="set-llm-badge ok">{labels.running}</span>}
                  </span>
                  <span className="set-llm-model-verdict">
                    {llmFill(labels.downloadSize, { n: entry.sizeGB })}
                  </span>
                  <button
                    type="button"
                    className="set-llm-btn"
                    disabled={running || runtime?.running === true}
                    onClick={() => void startModel(entry.id)}
                  >
                    {labels.start}
                  </button>
                  <button
                    type="button"
                    className="set-llm-btn"
                    disabled={!running}
                    onClick={() => void applyLocalModel(entry.id)}
                  >
                    {labels.useLocal}
                  </button>
                  <button
                    type="button"
                    className="set-llm-btn"
                    disabled={running}
                    onClick={() => {
                      void api()
                        ?.remove(entry.id)
                        .then(() => {
                          setActiveId((current) => (current === entry.id ? '' : current))
                          return load()
                        })
                        .catch((error: unknown) =>
                          setNotice(error instanceof Error ? error.message : String(error)),
                        )
                    }}
                  >
                    {labels.remove}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <p className="set-llm-note">{labels.installedHint}</p>
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.recommend}</h3>
        </div>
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
              <ModelAction
                id={rec.primary.spec.id}
                labels={labels}
                installed={isInstalled(rec.primary.spec.id)}
                downloading={downloading}
                onDownload={() => void download(rec.primary!.spec.id)}
                onCancel={() => void api()?.cancelDownload()}
                onRemove={() =>
                  void api()
                    ?.remove(rec.primary!.spec.id)
                    .then(() => void load())
                }
              />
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
            downloading={downloading}
            onDownload={(id) => void download(id)}
          />
        )}
        {rec && rec.rejected.length > 0 && (
          <details className="set-llm-fold">
            <summary>
              {labels.rejected}（{rec.rejected.length}）
            </summary>
            <AssessmentList
              title=""
              items={rec.rejected}
              labels={labels}
              installed={installed}
              downloading={null}
              onDownload={(id) => void download(id)}
            />
          </details>
        )}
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
              const next = event.target.value as LocalPriority
              setPriority(next)
              void (async () => {
                const office = window.aiOffice
                if (!office?.getAiSettings || !office.setAiSettings) return
                const settings = await office.getAiSettings()
                await office.setAiSettings({ ...settings, localLlm: { priority: next } })
              })()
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

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.kinds}</h3>
        </div>
        <ul className="set-llm-kinds">
          {KINDS.map((kind) => (
            <li key={kind.id} className="set-llm-kind">
              <span className="set-llm-kind-name">{kind.label}</span>
              <span className="set-llm-kind-meta">
                models/{kind.id} · :{kind.port}
              </span>
              <span className="set-llm-kind-state">{labels.comingSoon}</span>
            </li>
          ))}
        </ul>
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

function ModelAction({
  id,
  labels,
  installed,
  downloading,
  onDownload,
  onCancel,
  onRemove,
}: {
  id: string
  labels: ReturnType<typeof llmLabels>
  installed: boolean
  downloading: ProgressEvent | null
  onDownload(): void
  onCancel(): void
  onRemove(): void
}): React.JSX.Element {
  if (installed) {
    return (
      <span className="set-llm-actions">
        <span className="set-llm-badge ok">{labels.installed}</span>
        <button type="button" className="set-llm-btn" onClick={onRemove}>
          {labels.remove}
        </button>
      </span>
    )
  }
  if (downloading && downloading.modelId === id) {
    return (
      <span className="set-llm-actions">
        <span className="set-llm-primary-meta">{labels.downloading}</span>
        <button type="button" className="set-llm-btn" onClick={onCancel}>
          {labels.cancel}
        </button>
      </span>
    )
  }
  return (
    <span className="set-llm-actions">
      <button
        type="button"
        className="set-llm-btn primary"
        disabled={downloading !== null}
        onClick={onDownload}
      >
        {labels.download}
      </button>
    </span>
  )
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
  downloading,
  onDownload,
}: {
  title: string
  items: readonly ModelAssessment[]
  labels: ReturnType<typeof llmLabels>
  installed: Array<{ id: string }>
  downloading: ProgressEvent | null
  onDownload(id: string): void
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
              {done ? (
                <span className="set-llm-badge ok">{labels.installed}</span>
              ) : (
                <button
                  type="button"
                  className="set-llm-btn"
                  disabled={downloading !== null}
                  onClick={() => onDownload(item.spec.id)}
                >
                  {labels.download}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
