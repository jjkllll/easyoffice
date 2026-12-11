import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MacroEditor, type MacroEditorAdapter } from '@easyoffice/ui/macro-editor'
import { macroFill, macroLabels } from '@easyoffice/ui'
import {
  parseMacro,
  runHeadlessMacro,
  validateMacro,
  createCatalog,
  type MacroDoc,
  type MacroListEntry,
  type MacroRunReport,
} from '../../../../../packages/macros/src'

/** Apps whose macros can be listed here; "any" is the file-level pipeline. */
const APP_ORDER = ['docs', 'sheets', 'slides', 'pdf', 'markdown', 'html', 'image', 'any'] as const
const APP_LABEL: Record<string, string> = {
  docs: '文档',
  sheets: '表格',
  slides: '演示',
  pdf: 'PDF',
  markdown: 'Markdown',
  html: 'HTML',
  image: '图像',
  any: '跨界面 / 文件',
}

/** Step kinds that need no editor window: only these can run from the home screen. */
const HEADLESS_KINDS = new Set(['cli', 'fs', 'ai', 'human'])

function isHeadless(macro: MacroDoc): boolean {
  return macro.steps.every((step) => HEADLESS_KINDS.has(step.kind))
}

/** Structural validation only: a full capability check needs the app's own host. */
function structuralIssues(text: string): string[] {
  const parsed = parseMacro(text)
  if (!parsed.ok) return [parsed.error]
  return validateMacro(parsed.parsed.macro, {
    app: parsed.parsed.macro.app,
    catalog: createCatalog([]),
    skipCapabilities: true,
    allowCrossApp: true,
  }).map((issue) => `${issue.at}: ${issue.message}`)
}

const REFERENCE = [
  '步骤类型（每步 kind）：',
  'docOps / sheetOps / pdfOps / mdOps / htmlOps / imageOps —— 在对应编辑器中运行，宿主不同',
  'cli { args:string[], roots?:string[], cwd?, stdin? } —— 捆绑 CLI，仅文档命令白名单',
  'fs  { op:"copy"|"move"|"rename"|"mkdir", from?, to, roots:string[] }',
  'ai  { prompt, system?, json?:boolean } —— 单发调用当前激活模型',
  'forEach { over, glob, as } —— 批处理；文件级宏最多 3 个并发',
  '变量：${inputs.x}、${file.path|name|stem|ext}、${steps.<id>.data}',
].join('\n')

export function MacroLibrary(): React.JSX.Element {
  const lang = document.documentElement.lang || 'zh'
  const labels = macroLabels(lang)
  const bridge = window.macroApi
  const [entries, setEntries] = useState<MacroListEntry[]>([])
  const [errors, setErrors] = useState<{ file: string; message: string }[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [editor, setEditor] = useState<{ open: boolean; draft: string | null }>({
    open: false,
    draft: null,
  })
  const [prompt, setPrompt] = useState<{ macro: MacroDoc; value: string } | null>(null)
  const runRef = useRef<AbortController | null>(null)

  const load = useCallback(async (): Promise<void> => {
    if (!bridge) return
    try {
      const result = await bridge.list()
      setEntries(result.macros)
      setErrors(result.errors)
    } catch {
      setEntries([])
    }
  }, [bridge])

  useEffect(() => {
    void load()
    return bridge?.onChanged(() => void load())
  }, [bridge, load])

  const groups = useMemo(() => {
    const byApp = new Map<string, MacroListEntry[]>()
    for (const entry of entries) {
      const app = entry.macro.app
      const list = byApp.get(app) ?? []
      list.push(entry)
      byApp.set(app, list)
    }
    return APP_ORDER.filter((app) => byApp.has(app)).map((app) => ({
      app,
      entries: (byApp.get(app) ?? []).sort((a, b) => a.macro.name.localeCompare(b.macro.name)),
    }))
  }, [entries])

  const run = async (macro: MacroDoc): Promise<void> => {
    if (!bridge || busy) return
    if (macro.inputs?.some((input) => input.name === 'dir')) {
      const picked = await bridge.pickDir()
      if (!picked.ok || !picked.path) return
      setPrompt(null)
      await start(macro, { dir: picked.path })
      return
    }
    if (macro.inputs && macro.inputs.length > 0) {
      setPrompt({ macro, value: macro.inputs[0]?.default ?? '' })
      return
    }
    await start(macro, {})
  }

  const start = async (macro: MacroDoc, inputs: Record<string, unknown>): Promise<void> => {
    if (!bridge || busy) return
    const controller = new AbortController()
    runRef.current = controller
    setBusy(macro.id)
    setStatus({ ok: true, text: `${macro.name} …` })
    let report: MacroRunReport
    try {
      report = await runHeadlessMacro(macro, bridge, {
        inputs,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type !== 'step-start') return
          const where = event.iteration === undefined ? '' : ` #${event.iteration + 1}`
          setStatus({
            ok: true,
            text: `${macro.name} · ${event.index + 1}/${macro.steps.length}${where}`,
          })
        },
      })
    } catch (error) {
      report = {
        ok: false,
        macroId: macro.id,
        dryRun: false,
        changed: 0,
        steps: [],
        stop: { reason: 'error', message: error instanceof Error ? error.message : String(error) },
      }
    }
    runRef.current = null
    setBusy(null)
    void bridge.logRun({
      app: macro.app,
      macroId: macro.id,
      ok: report.ok,
      changed: report.changed,
      durationMs: 0,
      steps: report.steps.map((step) => ({
        index: step.index,
        kind: step.kind,
        ok: step.ok,
        durationMs: step.durationMs,
        ...(step.error ? { error: step.error } : {}),
      })),
    })
    setStatus(
      report.ok
        ? {
            ok: true,
            text: macroFill(labels.applied, {
              n: String(report.steps.filter((step) => !step.skipped).length),
              c: String(report.changed),
            }),
          }
        : {
            ok: false,
            text: macroFill(labels.failed, { why: report.stop?.message ?? macro.name }),
          },
    )
    await load()
  }

  const editorAdapter = useMemo<MacroEditorAdapter>(
    () => ({
      list: async () => {
        if (!bridge) throw new Error('the macro host is unavailable')
        return bridge.list()
      },
      save: async (text) => {
        if (!bridge) return { ok: false, error: 'the macro host is unavailable' }
        return bridge.save(text)
      },
      remove: async (id) => {
        if (!bridge) return { ok: false, error: 'the macro host is unavailable' }
        return bridge.remove(id)
      },
      history: async (id) => {
        if (!bridge) return { ok: false, versions: [] }
        return bridge.history(id)
      },
      validate: structuralIssues,
      reference: REFERENCE,
    }),
    [bridge],
  )

  if (!bridge) {
    return (
      <section className="macro-lib">
        <p className="macro-lib-empty">这个版本没有宏宿主。</p>
      </section>
    )
  }

  return (
    <section className="macro-lib" aria-label={labels.title}>
      <header className="macro-lib-head">
        <h2 className="macro-lib-title">宏</h2>
        <span className="macro-lib-count">{entries.length}</span>
        <button
          type="button"
          className="macro-lib-btn"
          onClick={() => setEditor({ open: true, draft: null })}
        >
          {labels.newMacro}
        </button>
        <button type="button" className="macro-lib-btn" onClick={() => void load()}>
          刷新
        </button>
        {status && (
          <span className={`macro-lib-status${status.ok ? '' : ' error'}`} role="status">
            {status.text}
          </span>
        )}
        {busy && (
          <button type="button" className="macro-lib-btn" onClick={() => runRef.current?.abort()}>
            {labels.cancel}
          </button>
        )}
      </header>

      <p className="macro-lib-hint">
        宏文件保存在 userData/macros/，改文件即热更新；只有 cli / fs / ai
        步骤的宏可以在这里直接运行， 界面类宏请到对应编辑器的动作条运行。
      </p>

      {groups.map((group) => (
        <div key={group.app} className="macro-lib-group">
          <h3 className="macro-lib-group-title">{APP_LABEL[group.app] ?? group.app}</h3>
          <ul className="macro-lib-list">
            {group.entries.map((entry) => {
              const macro = entry.macro
              const headless = isHeadless(macro)
              return (
                <li key={macro.id} className="macro-lib-row">
                  <div className="macro-lib-row-main">
                    <span className="macro-lib-name">{macro.name}</span>
                    {entry.builtin && <span className="macro-lib-badge">{labels.builtin}</span>}
                    {macro.forEach && <span className="macro-lib-badge">批量</span>}
                    {macro.requiresConfirm?.includes('destructive') && (
                      <span className="macro-lib-badge danger">破坏性</span>
                    )}
                  </div>
                  <div className="macro-lib-row-desc">{macro.description ?? macro.id}</div>
                  <div className="macro-lib-row-actions">
                    <button
                      type="button"
                      className="macro-lib-btn primary"
                      disabled={!headless || busy !== null}
                      title={headless ? undefined : '需在对应编辑器中运行'}
                      onClick={() => void run(macro)}
                    >
                      {busy === macro.id ? '…' : labels.run}
                    </button>
                    <button
                      type="button"
                      className="macro-lib-btn"
                      onClick={() => setEditor({ open: true, draft: entry.text ?? null })}
                    >
                      编辑
                    </button>
                    {!entry.builtin && (
                      <button
                        type="button"
                        className="macro-lib-btn danger"
                        onClick={() => {
                          void bridge.remove(macro.id).then(() => void load())
                        }}
                      >
                        {labels.remove}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      ))}

      {entries.length === 0 && (
        <p className="macro-lib-empty">还没有宏。点「新建宏」或让 AI 帮你做一个。</p>
      )}

      {errors.length > 0 && (
        <div className="macro-lib-errors">
          <h3>无法加载的宏文件</h3>
          <ul>
            {errors.map((error) => (
              <li key={error.file}>
                <code>{error.file}</code> — {error.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <MacroEditor
        open={editor.open}
        lang={lang}
        draft={editor.draft}
        adapter={editorAdapter}
        onClose={() => setEditor({ open: false, draft: null })}
      />

      {prompt && (
        <div
          className="macro-lib-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPrompt(null)
          }}
        >
          <div
            className="macro-lib-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={prompt.macro.name}
          >
            <h3>{prompt.macro.name}</h3>
            <label className="macro-lib-field">
              <span>{prompt.macro.inputs?.[0]?.label ?? prompt.macro.inputs?.[0]?.name}</span>
              <input
                value={prompt.value}
                onChange={(event) => setPrompt({ macro: prompt.macro, value: event.target.value })}
              />
            </label>
            <div className="macro-lib-dialog-foot">
              <button
                type="button"
                className="macro-lib-btn primary"
                onClick={() => {
                  const ready = prompt
                  setPrompt(null)
                  void start(ready.macro, { [ready.macro.inputs![0]!.name]: ready.value })
                }}
              >
                {labels.run}
              </button>
              <button type="button" className="macro-lib-btn" onClick={() => setPrompt(null)}>
                {labels.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
