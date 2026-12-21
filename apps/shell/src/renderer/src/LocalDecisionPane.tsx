import { useCallback, useEffect, useRef, useState } from 'react'
import { DECISION_CATALOG, overallBudget } from '../../../../../packages/local-models/src'
import type { ModelSpec } from '../../../../../packages/local-models/src'
import type { AiLocalDecisionSettings, AiLocalRoute } from '@easyoffice/ai-provider/browser'
import { DownloadAlert, useDownloadAlert } from './local-models-alert'
import { localModelsApi } from './local-models-api'
import { llmFill, llmLabels } from './llm-labels'
import { useI18n } from './locale'

/**
 * 设置 › 大语言模型 › 本地决策模型.
 *
 * One decision model at a time, in its own process on its own port, next to the
 * language model (which this page does not touch). Everything here is about the
 * decision job: low latency, structured output, short answers.
 */

const ROUTE_OPTIONS: Array<{ id: AiLocalRoute; zh: string; en: string }> = [
  { id: 'manual', zh: '仅在选择框里手动选', en: 'Only when picked in the model list' },
  { id: 'tool-turns', zh: '需要工具/规划的回合自动使用', en: 'Tool and planning turns use it' },
  { id: 'always', zh: '所有对话都使用', en: 'Every turn uses it' },
]

export function LocalDecisionPane(): React.JSX.Element {
  const { t } = useI18n()
  const labels = llmLabels(document.documentElement.lang)
  const [decision, setDecision] = useState<AiLocalDecisionSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const [installed, setInstalled] = useState<
    Array<{ id: string; label: string; sizeGB: number; decisionCapable?: boolean }>
  >([])
  const [running, setRunning] = useState(false)
  const [decisionCatalog, setDecisionCatalog] = useState<readonly ModelSpec[]>(DECISION_CATALOG)
  const [port, setPort] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [routeInput, setRouteInput] = useState('')
  const [routeApp, setRouteApp] = useState('docs')
  const [routeResult, setRouteResult] = useState<null | {
    outcome: string
    reason: string
    skill: { id: string; label: string } | null
    confidence: number
    alternatives: Array<{ id: string; label: string; probability: number }>
    latencyMs: number
  }>(null)
  const [routing, setRouting] = useState(false)
  const [starting, setStarting] = useState(false)
  /** first click asks, second click deletes: a delete that "does nothing" is worse */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [rowNotice, setRowNotice] = useState<string | null>(null)
  const failure = useDownloadAlert()
  const [download, setDownload] = useState<{
    modelId: string
    phase: string
    received: number
    total: number
  } | null>(null)
  const [routeLog, setRouteLog] = useState<
    Array<{
      at: string
      app: string
      intent: string
      outcome: string
      reason: string
      shadow: boolean
      confidence: number
      skill: { id: string; label: string } | null
    }>
  >([])
  const [autoStart, setAutoStart] = useState(false)
  const [machine, setMachine] = useState<Awaited<
    ReturnType<NonNullable<ReturnType<typeof localModelsApi>>['machine']>
  > | null>(null)

  useEffect(() => {
    const bridge = localModelsApi()
    if (!bridge?.catalog) return
    void bridge
      .catalog()
      .then((catalog) => setDecisionCatalog(catalog.decision))
      .catch(() => {
        // the built-in catalogue stays when the local cache is unreadable
      })
  }, [])

  const load = useCallback(async (): Promise<void> => {
    const office = window.aiOffice
    const bridge = localModelsApi()
    if (office?.getAiSettings) {
      const settings = await office.getAiSettings()
      if (!dirtyRef.current) {
        setDecision(
          settings.localLlm?.decision ?? {
            enabled: false,
            modelId: '',
            route: 'tool-turns',
            fallbackToMain: true,
            context: 8_192,
            maxTokens: 1_024,
            temperature: 0.2,
            jsonMode: true,
          },
        )
        setDirty(false)
        setSaved(false)
      }
    }
    if (!bridge) return
    setInstalled(await bridge.installed())
    // a download started before this page opened is still running: show it,
    // otherwise the row offers "下载" again and the click fails
    const state = await (
      bridge as unknown as {
        downloadState?: () => Promise<{
          modelId: string
          phase: string
          received: number
          total: number
        } | null>
      }
    ).downloadState?.()
    setDownload(state ?? null)
    setMachine(await bridge.machine())
    const status = await bridge.runtimeStatus()
    // per-slot: a chat model running next door must not hide this slot's state
    const decisionUp = (status.roles ?? []).includes('decision')
    setRunning(decisionUp)
    setPort(decisionUp ? status.port : null)
    const bridgeWithAuto = bridge as unknown as { decisionAutoStart?: () => Promise<boolean> }
    if (bridgeWithAuto.decisionAutoStart && !dirtyRef.current) {
      setAutoStart(await bridgeWithAuto.decisionAutoStart())
    }
  }, [])

  const loadLog = useCallback(async (): Promise<void> => {
    const bridge = localModelsApi() as unknown as {
      routeLog?: () => Promise<typeof routeLog>
    }
    if (!bridge?.routeLog) return
    setRouteLog(await bridge.routeLog())
  }, [])

  useEffect(() => {
    void load()
    void loadLog()
  }, [load, loadLog, failure])

  useEffect(() => {
    const bridge = localModelsApi()
    if (!bridge) return
    return bridge.onProgress((event) => {
      setDownload(
        ['done', 'error', 'cancelled'].includes(event.phase)
          ? null
          : {
              modelId: event.modelId,
              phase: event.phase,
              received: event.received,
              total: event.total,
            },
      )
      if (event.phase === 'done') void load()
      failure.onEvent(event)
    })
  }, [load, failure])

  const update = (patch: Partial<AiLocalDecisionSettings>): void => {
    setDecision((current) => (current ? { ...current, ...patch } : current))
    setDirty(true)
    setSaved(false)
  }

  const saveAll = async (): Promise<void> => {
    const office = window.aiOffice
    if (!office?.getAiSettings || !office.setAiSettings || !decision) return
    setSaving(true)
    setNotice(null)
    try {
      const settings = await office.getAiSettings()
      await office.setAiSettings({
        ...settings,
        localLlm: {
          ...settings.localLlm,
          priority: settings.localLlm?.priority ?? 'local-first',
          decision: { ...decision },
        },
      })
      const bridge = localModelsApi() as unknown as {
        setDecisionAutoStart?: (enabled: boolean) => Promise<boolean>
      }
      if (bridge?.setDecisionAutoStart) await bridge.setDecisionAutoStart(autoStart)
      setDirty(false)
      setSaved(true)
      // Turning auto-start on should take effect now as well as at next launch.
      if (autoStart && decision.enabled && decision.modelId && !running) await start()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const start = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge || !decision?.modelId) return
    setBusy(true)
    setNotice(null)
    setStarting(true)
    try {
      const started = await bridge.startRuntime({
        modelId: decision.modelId,
        role: 'decision',
        context: decision.context,
      })
      if (started.evicted === 'chat') {
        setNotice('已停止自动启动的对话模型以释放内存，决策模型已启动。')
      }
      // the server answers a moment after the process spawns: poll instead of
      // requiring the user to close and reopen the page
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await load()
        const status = await bridge.runtimeStatus()
        if ((status.roles ?? []).includes('decision')) break
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      await load()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setStarting(false)
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    setBusy(true)
    try {
      await localModelsApi()?.stopRuntime('decision')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const test = async (): Promise<void> => {
    const bridge = localModelsApi()
    if (!bridge || !decision?.modelId) return
    setBusy(true)
    setNotice(null)
    try {
      const result = await bridge.test({
        modelId: decision.modelId,
        context: decision.context,
        role: 'decision',
      })
      setNotice(result.stages.map((stage) => `${stage.ok ? '✓' : '✗'} ${stage.detail}`).join(' · '))
      await load()
    } finally {
      setBusy(false)
    }
  }

  const chooseFolder = (): void => {
    const bridge = localModelsApi() as unknown as {
      pickModelsDir?: () => Promise<{ ok: boolean; dir?: string }>
    }
    if (!bridge?.pickModelsDir) {
      // a bridge-less window must say so instead of looking like a dead button
      setNotice('这个窗口不能更改模型目录（宿主不可用）')
      return
    }
    void bridge
      .pickModelsDir()
      .then((result) => {
        if (result?.ok) {
          const info = result as { oldModels?: number; oldRoot?: string }
          void load()
          if ((info.oldModels ?? 0) > 0) {
            setNotice(
              `模型目录已更改；旧目录还有 ${info.oldModels} 个模型未自动迁移${info.oldRoot ? `（${info.oldRoot}）` : ''}，请从旧目录复制过来或重新下载。`,
            )
          } else {
            setNotice(null)
          }
        }
      })
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : String(error)))
  }

  const folderRow = (
    <div className="set-llm-row set-llm-row-tight">
      <button type="button" className="set-llm-btn set-llm-nowrap" onClick={chooseFolder}>
        {labels.modelsFolderChange}
      </button>
      <span className="set-llm-primary-meta">{labels.modelsFolderHint}</span>
    </div>
  )

  const decisionModels = installed.filter((entry) => entry.decisionCapable === true)

  void machine

  return (
    <div className="set-llm">
      <div className="set-pane-head">
        <h3 className="set-pane-title">{t('llmTabDecision')}</h3>
        <div className="set-pane-actions">
          {saved && !dirty && <span className="set-llm-primary-meta">{t('setAiSaved')}</span>}
          <button
            type="button"
            className="set-btn primary"
            disabled={!decision || !dirty || saving}
            onClick={() => void saveAll()}
          >
            {t('setAiSave')}
          </button>
        </div>
      </div>
      {notice && <p className="set-llm-warn set-llm-banner">{notice}</p>}
      {failure.alert && (
        <DownloadAlert
          alert={failure.alert}
          onDismiss={failure.dismiss}
          onChangeFolder={() => {
            failure.dismiss()
            chooseFolder()
          }}
        />
      )}

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <span className={`set-llm-badge${running ? ' ok' : ''}`}>
            {running
              ? `${labels.running} · :${port ?? '-'}`
              : starting
                ? labels.starting
                : labels.stopped}
          </span>
          <button
            type="button"
            className="set-llm-btn primary set-llm-nowrap"
            disabled={busy || !decision?.enabled || !decision.modelId || running}
            onClick={() => void start()}
          >
            {labels.start}
          </button>
          <button
            type="button"
            className="set-llm-btn set-llm-nowrap"
            disabled={busy || !running}
            onClick={() => void stop()}
          >
            {labels.stop}
          </button>
          <button
            type="button"
            className="set-llm-btn set-llm-nowrap"
            disabled={busy || !decision?.modelId}
            onClick={() => void test()}
          >
            {labels.test}
          </button>
        </div>

        {folderRow}

        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={decision?.enabled === true}
            onChange={(event) => update({ enabled: event.target.checked })}
          />
          <span>{labels.decisionEnable}</span>
        </label>
        <p className="set-llm-note">{labels.decisionEnableHint}</p>

        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={autoStart}
            disabled={!decision?.modelId}
            onChange={(event) => {
              setAutoStart(event.target.checked)
              setDirty(true)
              setSaved(false)
            }}
          />
          <span>{labels.decisionAutoStart}</span>
        </label>
        <p className="set-llm-note">
          {decision?.modelId ? labels.decisionAutoStartHint : labels.decisionAutoStartNoModel}
        </p>

        <div className="set-llm-row">
          <select
            className="set-llm-select"
            value={decision?.modelId ?? ''}
            onChange={(event) => update({ modelId: event.target.value })}
          >
            <option value="">{labels.decisionPick}</option>
            {decisionModels.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label} · {llmFill(labels.downloadSize, { n: entry.sizeGB })}
              </option>
            ))}
          </select>
        </div>
        {decisionModels.length === 0 && <p className="set-llm-note">{labels.decisionNoModels}</p>}
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.decisionRoute}</h3>
        </div>
        <div className="set-llm-row">
          <select
            className="set-llm-select"
            value={decision?.route ?? 'tool-turns'}
            onChange={(event) => update({ route: event.target.value as AiLocalRoute })}
          >
            {ROUTE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {document.documentElement.lang.startsWith('zh') ? option.zh : option.en}
              </option>
            ))}
          </select>
        </div>
        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={decision?.fallbackToMain !== false}
            onChange={(event) => update({ fallbackToMain: event.target.checked })}
          />
          <span>{labels.decisionFallback}</span>
        </label>
        <label className="set-llm-toggle">
          <input
            type="checkbox"
            checked={decision?.shadow !== false}
            onChange={(event) => update({ shadow: event.target.checked })}
          />
          <span>{labels.decisionShadow}</span>
        </label>
        <p className="set-llm-note">{labels.decisionRouteHint}</p>
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.decisionParams}</h3>
        </div>
        <dl className="set-llm-params">
          <dt>{labels.contextShort}</dt>
          <dd>
            <button
              type="button"
              className="set-llm-btn set-llm-nowrap"
              onClick={() =>
                update({ context: (decision?.context ?? 8_192) === 8_192 ? 16_384 : 8_192 })
              }
            >
              {Math.round((decision?.context ?? 8_192) / 1024)}k
            </button>
          </dd>
          <dt>{labels.decisionMaxTokens}</dt>
          <dd>{decision?.maxTokens ?? 1_024}</dd>
          <dt>{labels.decisionTemperature}</dt>
          <dd>{decision?.temperature ?? 0.2}</dd>
          <dt>{labels.decisionJson}</dt>
          <dd>
            <input
              type="checkbox"
              checked={decision?.jsonMode === true}
              onChange={(event) => update({ jsonMode: event.target.checked })}
            />
          </dd>
        </dl>
        <p className="set-llm-note">{labels.decisionParamsHint}</p>
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.decisionCatalog}</h3>
        </div>
        {decisionCatalog.length === 0 ? (
          <p className="set-llm-note">{labels.decisionCatalogHint}</p>
        ) : (
          <ul className="set-llm-rows">
            {decisionCatalog.map((spec) => {
              const ready = installed.some((entry) => entry.id === spec.id)
              return (
                <li key={spec.id} className="set-llm-rowitem">
                  <div className="set-llm-rowmain">
                    <span className="set-llm-rowname">
                      {spec.label}
                      <span className="set-llm-badge">{spec.quantization}</span>
                      {spec.api === 'systemone' && <span className="set-llm-badge">systemone</span>}
                    </span>
                    <span className="set-llm-rowdesc">
                      {ready ? labels.installed : (spec.note ?? '')}
                      {download?.modelId === spec.id ? ` · ${labels.downloading}` : ''}
                    </span>
                  </div>
                  <span className="set-llm-rowactions">
                    {ready ? (
                      <>
                        <button
                          type="button"
                          className="set-llm-btn set-llm-nowrap"
                          onClick={() => update({ modelId: spec.id, enabled: true })}
                        >
                          {labels.decisionUse}
                        </button>
                        <button
                          type="button"
                          className="set-llm-btn danger-btn set-llm-nowrap"
                          onClick={() => {
                            const bridge = localModelsApi()
                            if (!bridge) {
                              setRowNotice('宿主桥不可用，无法删除')
                              return
                            }
                            if (confirmDelete !== spec.id) {
                              setConfirmDelete(spec.id)
                              setRowNotice(null)
                              return
                            }
                            setConfirmDelete(null)
                            setRowNotice(null)
                            void bridge
                              .remove(spec.id)
                              .then(() => {
                                setRowNotice(`已删除 ${spec.label}`)
                                return load()
                              })
                              .catch((error: unknown) =>
                                setRowNotice(
                                  `删除失败：${error instanceof Error ? error.message : String(error)}`,
                                ),
                              )
                          }}
                        >
                          {confirmDelete === spec.id ? labels.confirmDelete : labels.remove}
                        </button>
                      </>
                    ) : spec.installable === false ? (
                      <span className="set-llm-badge">{labels.decisionNeedsConvert}</span>
                    ) : (
                      <button
                        type="button"
                        className="set-llm-btn primary set-llm-nowrap"
                        disabled={download !== null}
                        onClick={() => {
                          const bridge = localModelsApi()
                          if (!bridge) {
                            setRowNotice('宿主桥不可用，无法下载')
                            return
                          }
                          // a download already running (started before this page
                          // opened) must not be retried as a new request
                          if (download?.modelId === spec.id) return
                          setNotice(null)
                          setRowNotice(null)
                          void (async () => {
                            let source: string | undefined
                            let mirrorBase: string | undefined
                            try {
                              const settings = await window.aiOffice?.getAiSettings?.()
                              source = settings?.localLlm?.downloadSource
                              mirrorBase = settings?.localLlm?.mirrorBase
                            } catch {
                              // use the default source
                            }
                            await bridge.download(spec.id, source, mirrorBase)
                          })()
                            .then(() => load())
                            .catch((error: unknown) => {
                              const message = error instanceof Error ? error.message : String(error)
                              // "already downloading" is a state, not a failure
                              if (/already downloading/i.test(message)) {
                                void load()
                                return
                              }
                              setRowNotice(`下载失败：${message}`)
                            })
                        }}
                      >
                        {download?.modelId === spec.id ? labels.downloading : labels.download}
                      </button>
                    )}
                  </span>
                  <span className="set-llm-rowsize">
                    {llmFill(labels.downloadSize, { n: spec.weightGB })} ·{' '}
                    {Math.round(spec.contextTokens / 1024)}k · {spec.license ?? '-'}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        {download && (
          <div className="set-llm-progress">
            <span className="set-llm-progress-text">
              {download.phase === 'verifying'
                ? labels.verifying
                : download.phase === 'resolving'
                  ? labels.downloading
                  : `${labels.downloading} ${(download.received / 1024 ** 2).toFixed(0)} MB${
                      download.total > 0 ? ` / ${(download.total / 1024 ** 2).toFixed(0)} MB` : ''
                    }`}
            </span>
            <button
              type="button"
              className="set-llm-btn set-llm-nowrap"
              onClick={() => void localModelsApi()?.cancelDownload(download.modelId)}
            >
              {labels.cancel}
            </button>
          </div>
        )}
        {rowNotice && <p className="set-llm-note">{rowNotice}</p>}
        <p className="set-llm-note">{labels.decisionCatalogHint}</p>
      </section>

      <section className="set-llm-card">
        <div className="set-llm-card-head">
          <h3>{labels.routeTitle}</h3>
          <span className="set-llm-primary-meta">{labels.routeHint}</span>
        </div>
        <div className="set-llm-row">
          <select
            className="set-llm-select"
            value={routeApp}
            onChange={(event) => setRouteApp(event.target.value)}
          >
            {['docs', 'sheets', 'pdf', 'markdown', 'html', 'image'].map((app) => (
              <option key={app} value={app}>
                {app}
              </option>
            ))}
          </select>
          <input
            className="set-llm-input"
            placeholder={labels.routePlaceholder}
            value={routeInput}
            onChange={(event) => setRouteInput(event.target.value)}
          />
          <button
            type="button"
            className="set-llm-btn primary set-llm-nowrap"
            disabled={routing || !routeInput.trim()}
            onClick={() => {
              const bridge = localModelsApi() as unknown as {
                route?: (input: unknown) => Promise<{
                  outcome: string
                  reason: string
                  skill: { id: string; label: string } | null
                  confidence: number
                  alternatives: Array<{ id: string; label: string; probability: number }>
                  latencyMs: number
                }>
              }
              if (!bridge?.route) return
              setRouting(true)
              void bridge
                .route({ app: routeApp, intent: routeInput, context: {} })
                .then(setRouteResult)
                .finally(() => {
                  setRouting(false)
                  void loadLog()
                })
            }}
          >
            {routing ? labels.testing : labels.routeRun}
          </button>
        </div>
        {routeResult && (
          <p className={routeResult.outcome === 'skill' ? 'set-llm-note' : 'set-llm-warn'}>
            {routeResult.outcome === 'skill'
              ? `→ ${routeResult.skill?.label ?? routeResult.skill?.id} · ${Math.round(routeResult.confidence * 100)}% · ${routeResult.latencyMs}ms`
              : `→ ${routeResult.outcome} / ${routeResult.reason}${
                  routeResult.alternatives.length > 0
                    ? ` · ${routeResult.alternatives
                        .map((alt) => `${alt.label} ${Math.round(alt.probability * 100)}%`)
                        .join('、')}`
                    : ''
                }`}
          </p>
        )}
        <p className="set-llm-note">
          {labels.routeBudget
            .replace('{full}', String(overallBudget().fullCatalogTokens))
            .replace('{one}', String(overallBudget().skillScopedTokens))
            .replace('{n}', String(overallBudget().skillCount))}
        </p>
        {routeLog.length > 0 && (
          <ul className="set-llm-rows">
            {routeLog.slice(0, 8).map((entry) => (
              <li key={`${entry.at}-${entry.intent}`} className="set-llm-rowitem">
                <div className="set-llm-rowmain">
                  <span className="set-llm-rowname">
                    {entry.shadow && <span className="set-llm-badge">{labels.routeShadow}</span>}
                    {entry.intent.slice(0, 40)}
                  </span>
                  <span className="set-llm-rowdesc">
                    {entry.skill?.label ?? entry.outcome} · {Math.round(entry.confidence * 100)}%
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="set-llm-note">{labels.routeNote}</p>
      </section>
    </div>
  )
}
