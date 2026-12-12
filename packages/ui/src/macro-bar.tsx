import { useCallback, useEffect, useRef, useState } from 'react'
import { confirmNeed, summarizeRun } from '../../macros/src'
import { macroFill, macroLabels } from './strings-macros'
import type { MacroDoc, MacroRunEvent, MacroRunReport } from '../../macros/src'

/** What an app supplies; the bar itself never touches the shell or the editor. */
export interface MacroBarAdapter {
  /** runnable macros for this app (already validated/filtered) */
  list(): Promise<MacroDoc[]>
  run(
    macro: MacroDoc,
    inputs: Record<string, unknown>,
    opts: { signal: AbortSignal; onEvent: (event: MacroRunEvent) => void },
  ): Promise<MacroRunReport>
  pickDir?(): Promise<string | undefined>
  /** re-run only the batch items that failed last time (the host remembers them) */
  retryFailed?(
    macro: MacroDoc,
    opts: { signal: AbortSignal; onEvent: (event: MacroRunEvent) => void },
  ): Promise<MacroRunReport>
  /** subscribe to "macros changed" so a saved file appears without a reload */
  onChanged?(handler: () => void): () => void
}

export interface MacroBarProps {
  adapter: MacroBarAdapter
  lang: string
  /** opens the app's macro editor/manager, when it has one */
  onOpenEditor?: (() => void) | undefined
  /** disable selection-scoped macros (e.g. no selection in the document) */
  selectionBlocked?: boolean
  /** app id written into the local run log (e.g. "docs") */
  app?: string | undefined
}

interface RunState {
  macroId: string
  abort: AbortController
}

/** The bar can be hidden per app from that app's macro ribbon tab. */
export function readMacroBarHidden(key: string): boolean {
  try {
    return globalThis.localStorage?.getItem(key) === '1'
  } catch {
    return false
  }
}

export function setMacroBarHidden(key: string, hidden: boolean): void {
  try {
    globalThis.localStorage?.setItem(key, hidden ? '1' : '0')
    globalThis.dispatchEvent(new Event('macro-bar-visibility'))
  } catch {
    // a storage-less window just keeps the bar visible
  }
}

/** Macros the user already approved this session ("write" asks only once). */
const approved = new Set<string>()

/**
 * The shared macro row every editor panel mounts: one button per macro, input
 * prompts for macros that declare them, live step progress, cancel, and a final
 * report. Apps only supply an adapter (list/run), so the bar stays free of
 * host-specific imports.
 */
export function MacroBar({
  adapter,
  lang,
  onOpenEditor,
  selectionBlocked = false,
  app,
}: MacroBarProps): React.JSX.Element | null {
  const labels = macroLabels(lang)
  /** per-app visibility of the quick-run bar, toggled from that app's macro tab */
  const hideKey = app ? `macroBar:hidden:${app}` : ''
  const [hidden, setHidden] = useState(() => (hideKey ? readMacroBarHidden(hideKey) : false))
  useEffect(() => {
    if (!hideKey) return
    const sync = (): void => setHidden(readMacroBarHidden(hideKey))
    globalThis.addEventListener('macro-bar-visibility', sync)
    return () => globalThis.removeEventListener('macro-bar-visibility', sync)
  }, [hideKey])
  const [available, setAvailable] = useState(false)
  const [macros, setMacros] = useState<MacroDoc[]>([])
  const [prompt, setPrompt] = useState<{ macro: MacroDoc; values: Record<string, string> } | null>(
    null,
  )
  const [confirming, setConfirming] = useState<MacroDoc | null>(null)
  const [retry, setRetry] = useState<{ macro: MacroDoc; count: number } | null>(null)
  const [run, setRun] = useState<RunState | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const runningRef = useRef<RunState | null>(null)
  runningRef.current = run

  const load = useCallback(async (): Promise<void> => {
    try {
      setMacros(await adapter.list())
      setAvailable(true)
    } catch {
      // an unavailable host leaves the bar hidden
    }
  }, [adapter])

  useEffect(() => {
    void load()
    return adapter.onChanged?.(() => void load())
  }, [adapter, load])

  const begin = async (
    macro: MacroDoc,
    runner: (
      signal: AbortSignal,
      onEvent: (event: MacroRunEvent) => void,
    ) => Promise<MacroRunReport>,
  ): Promise<void> => {
    if (runningRef.current) return
    setRetry(null)
    const state: RunState = { macroId: macro.id, abort: new AbortController() }
    setRun(state)
    const startedAt = Date.now()
    setStatus({ ok: true, text: `${labels.running} 「${macro.name}」…` })
    const onEvent = (event: MacroRunEvent): void => {
      if (event.type !== 'step-start') return
      const where = event.iteration === undefined ? '' : ` #${event.iteration + 1}`
      setStatus({
        ok: true,
        text: `${labels.running} 「${macro.name}」 ${event.index + 1}/${macro.steps.length}${where}`,
      })
    }
    let report: MacroRunReport
    try {
      report = await runner(state.abort.signal, onEvent)
    } catch (error) {
      report = {
        ok: false,
        macroId: macro.id,
        dryRun: false,
        changed: 0,
        steps: [],
        stop: {
          reason: 'error',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
    setRun(null)
    if (app && !report.dryRun) {
      // structural lookup: the ui package must not depend on one app's global typings
      const bridge = (globalThis as { macroApi?: { logRun(entry: unknown): Promise<void> } })
        .macroApi
      void bridge?.logRun(summarizeRun(macro, report, Date.now() - startedAt))
    }
    if (state.abort.signal.aborted) {
      setStatus({ ok: false, text: labels.cancelled })
      return
    }
    const failedIterations = report.failedIterations?.length ?? 0
    if (macro.forEach && failedIterations > 0 && adapter.retryFailed) {
      setRetry({ macro, count: failedIterations })
    } else {
      setRetry(null)
    }
    const failedSteps = report.steps.filter((step) => !step.ok && !step.skipped).length
    setStatus(
      report.ok || (failedSteps > 0 && report.steps.some((step) => step.ok))
        ? {
            ok: true,
            text:
              macroFill(labels.applied, {
                n: String(report.steps.filter((step) => !step.skipped).length),
                c: String(report.changed),
              }) + (failedSteps > 0 ? ` · ${failedSteps} failed` : ''),
          }
        : {
            ok: false,
            text: macroFill(labels.failed, { why: report.stop?.message ?? macro.name }),
          },
    )
  }

  const start = (macro: MacroDoc, inputs: Record<string, unknown>): Promise<void> =>
    begin(macro, (signal, onEvent) => adapter.run(macro, inputs, { signal, onEvent }))

  const startRetry = (macro: MacroDoc): Promise<void> => {
    const retryRunner = adapter.retryFailed
    if (!retryRunner) return Promise.resolve()
    return begin(macro, (signal, onEvent) => retryRunner(macro, { signal, onEvent }))
  }

  const proceed = (macro: MacroDoc): void => {
    if (macro.inputs && macro.inputs.length > 0) {
      const values: Record<string, string> = {}
      for (const input of macro.inputs) values[input.name] = input.default ?? ''
      setPrompt({ macro, values })
      return
    }
    void start(macro, {})
  }

  const activate = (macro: MacroDoc): void => {
    if (runningRef.current) return
    if (confirmNeed(macro, approved.has(macro.id)) !== 'none') {
      setConfirming(macro)
      return
    }
    proceed(macro)
  }

  if (hidden) return null
  if (!available || (macros.length === 0 && !onOpenEditor)) return null

  return (
    <div className="macro-bar" role="group" aria-label={labels.bar}>
      {macros.map((macro) => {
        const selectionOnly = macro.scope === 'selection' && selectionBlocked
        return (
          <button
            key={macro.id}
            type="button"
            className="macro-chip"
            disabled={run !== null || selectionOnly}
            title={macro.description ?? macro.name}
            onClick={() => activate(macro)}
          >
            {run?.macroId === macro.id ? '…' : macro.name}
          </button>
        )
      })}
      {run && (
        <button
          type="button"
          className="macro-chip macro-chip-cancel"
          onClick={() => run.abort.abort()}
        >
          {labels.cancel}
        </button>
      )}
      {retry && !run && (
        <button
          type="button"
          className="macro-chip macro-chip-retry"
          onClick={() => void startRetry(retry.macro)}
        >
          {macroFill(labels.retryFailed, { n: String(retry.count) })}
        </button>
      )}
      {onOpenEditor && (
        <button
          type="button"
          className="macro-chip macro-chip-manage"
          onClick={onOpenEditor}
          title={labels.manage}
          aria-label={labels.manage}
        >
          + {labels.manage}
        </button>
      )}
      {status && (
        <span className={`macro-status${status.ok ? '' : ' error'}`} role="status">
          {status.text}
        </span>
      )}

      {confirming && (
        <div
          className="macro-prompt-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setConfirming(null)
          }}
        >
          <div
            className="macro-prompt"
            role="dialog"
            aria-modal="true"
            aria-label={labels.confirmTitle}
          >
            <h2 className="macro-prompt-title">{confirming.name}</h2>
            <p className="macro-prompt-note">
              {macroFill(labels.confirmBody, { n: String(confirming.steps.length) })}
              {confirming.description ? ` ${confirming.description}` : ''}
            </p>
            {(confirming.requiresConfirm ?? []).includes('destructive') && (
              <p className="macro-prompt-note warning">{labels.confirmDestructive}</p>
            )}
            <div className="macro-prompt-foot">
              <button
                type="button"
                className="macro-prompt-btn primary"
                onClick={() => {
                  approved.add(confirming.id)
                  const macro = confirming
                  setConfirming(null)
                  proceed(macro)
                }}
              >
                {labels.run}
              </button>
              <button
                type="button"
                className="macro-prompt-btn"
                onClick={() => setConfirming(null)}
              >
                {labels.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {prompt && (
        <div
          className="macro-prompt-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPrompt(null)
          }}
        >
          <div
            className="macro-prompt"
            role="dialog"
            aria-modal="true"
            aria-label={prompt.macro.name}
          >
            <h2 className="macro-prompt-title">{prompt.macro.name}</h2>
            <div className="macro-prompt-fields">
              {prompt.macro.inputs?.map((input) => (
                <label key={input.name} className="macro-prompt-field">
                  <span>{input.label ?? input.name}</span>
                  {input.type === 'dir' ? (
                    <span className="macro-prompt-dir">
                      <code>{prompt.values[input.name] || '—'}</code>
                      <button
                        type="button"
                        className="macro-prompt-btn"
                        onClick={() => {
                          void adapter.pickDir?.().then((picked: string | undefined) => {
                            if (!picked) return
                            setPrompt((current) =>
                              current
                                ? {
                                    ...current,
                                    values: { ...current.values, [input.name]: picked },
                                  }
                                : current,
                            )
                          })
                        }}
                      >
                        {labels.chooseFolder}
                      </button>
                    </span>
                  ) : input.type === 'select' ? (
                    <select
                      className="macro-prompt-select"
                      value={prompt.values[input.name] ?? ''}
                      onChange={(event) =>
                        setPrompt((current) =>
                          current
                            ? {
                                ...current,
                                values: { ...current.values, [input.name]: event.target.value },
                              }
                            : current,
                        )
                      }
                    >
                      {(input.options ?? []).map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className="macro-prompt-input"
                      value={prompt.values[input.name] ?? ''}
                      onChange={(event) =>
                        setPrompt((current) =>
                          current
                            ? {
                                ...current,
                                values: { ...current.values, [input.name]: event.target.value },
                              }
                            : current,
                        )
                      }
                    />
                  )}
                </label>
              ))}
            </div>
            <div className="macro-prompt-foot">
              <button
                type="button"
                className="macro-prompt-btn primary"
                disabled={prompt.macro.inputs?.some(
                  (input) => input.required !== false && !prompt.values[input.name],
                )}
                onClick={() => {
                  const ready = prompt
                  setPrompt(null)
                  void start(ready.macro, ready.values)
                }}
              >
                {labels.run}
              </button>
              <button type="button" className="macro-prompt-btn" onClick={() => setPrompt(null)}>
                {labels.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
