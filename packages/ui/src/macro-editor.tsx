import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { macroLabels } from './strings-macros'
import {
  commentDropWarning,
  parseMacro,
  type MacroDoc,
  type MacroHistoryResult,
  type MacroHistoryVersion,
  type MacroListEntry,
  type MacroListResult,
  type MacroRunReport,
  type MacroSaveResult,
} from '../../macros/src'

/** What one app must supply for the shared macro editor. */
export interface MacroEditorAdapter {
  list(): Promise<MacroListResult>
  save(text: string): Promise<MacroSaveResult>
  remove(id: string): Promise<{ ok: boolean; error?: string }>
  history(id: string): Promise<MacroHistoryResult>
  /** parse + structural + capability checks for this app; [] when runnable */
  validate(text: string): string[]
  /** the app's capability reference, shown beside the code */
  reference: string
  /** the starting text for "new macro" (app-specific step skeleton), defaults to a docs example */
  newMacroText?: string
  /** optional: prove ops against the live document without applying */
  dryRun?(macro: MacroDoc): Promise<MacroRunReport>
}

const NEW_MACRO = `// 宏：新建宏
// 作用：描述这个宏做什么（这段注释会保留在文件里）
{
  id: "app.my-macro",
  app: "docs",
  name: "新建宏",
  version: 1,
  scope: "document",
  steps: [],
}
`

export interface MacroEditorProps {
  open: boolean
  lang: string
  adapter: MacroEditorAdapter
  /** text handed in by the AI tool; null opens the selected/current macro */
  draft: string | null
  onClose: () => void
}

/**
 * The shared macro editor: the file is the interface. Textarea + line numbers,
 * the app's capability reference, optional dry run, versions, and the comment
 * guard. Apps only supply an adapter (list/save/remove/validate/reference).
 */
export function MacroEditor({
  open,
  lang,
  adapter,
  draft,
  onClose,
}: MacroEditorProps): React.JSX.Element | null {
  const labels = macroLabels(lang)
  const [entries, setEntries] = useState<MacroListEntry[]>([])
  const initial = adapter.newMacroText ?? NEW_MACRO
  const [text, setText] = useState(initial)
  const [loadedText, setLoadedText] = useState(initial)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [versions, setVersions] = useState<MacroHistoryVersion[]>([])
  const gutterRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(async (): Promise<MacroListEntry[]> => {
    try {
      const result = await adapter.list()
      setEntries(result.macros)
      return result.macros
    } catch {
      return []
    }
  }, [adapter])

  useEffect(() => {
    if (!open) return
    void (async () => {
      const list = await refresh()
      if (draft !== null) {
        setText(draft)
        setLoadedText(draft)
      } else {
        const preferred = list.find((entry) => !entry.builtin) ?? list[0]
        if (preferred) {
          const stored = preferred.text ?? adapter.newMacroText ?? NEW_MACRO
          setText(stored)
          setLoadedText(stored)
        }
      }
      setStatus(null)
      setVersions([])
    })()
  }, [open, draft, refresh, adapter.newMacroText])

  const parsed = useMemo(() => parseMacro(text), [text])
  const issues = useMemo(() => {
    if (!parsed.ok) return [parsed.error]
    return adapter.validate(text)
  }, [adapter, parsed, text])
  const dropWarning = useMemo(() => commentDropWarning(loadedText, text), [loadedText, text])
  const currentId = parsed.ok ? parsed.parsed.macro.id : ''
  const current = entries.find((entry) => entry.macro.id === currentId)

  useEffect(() => {
    if (!open || !currentId) {
      setVersions([])
      return
    }
    void adapter
      .history(currentId)
      .then((result) => setVersions(result.ok ? result.versions : []))
      .catch(() => setVersions([]))
  }, [adapter, open, currentId])

  if (!open) return null

  const load = (next: MacroListEntry): void => {
    const stored = next.text ?? adapter.newMacroText ?? NEW_MACRO
    setText(stored)
    setLoadedText(stored)
    setStatus(null)
  }

  const save = async (): Promise<void> => {
    if (issues.length > 0) {
      setStatus({ ok: false, text: labels.invalid })
      return
    }
    const result = await adapter.save(text)
    if (!result.ok) {
      const detail =
        result.issues?.map((issue) => `${issue.at}: ${issue.message}`).join('; ') ??
        result.error ??
        ''
      setStatus({ ok: false, text: detail })
      return
    }
    const list = await refresh()
    const saved = list.find((entry) => entry.macro.id === result.id)
    if (saved?.text) {
      setText(saved.text)
      setLoadedText(saved.text)
    }
    setStatus({ ok: true, text: labels.saved })
  }

  const dryRun = async (): Promise<void> => {
    if (!parsed.ok) {
      setStatus({ ok: false, text: parsed.error })
      return
    }
    if (issues.length > 0) {
      setStatus({ ok: false, text: issues.join('; ') })
      return
    }
    if ((parsed.parsed.macro.inputs?.length ?? 0) > 0) {
      setStatus({ ok: true, text: labels.needsInputs })
      return
    }
    if (!adapter.dryRun) {
      setStatus({ ok: false, text: labels.noDryRun })
      return
    }
    const report = await adapter.dryRun(parsed.parsed.macro)
    setStatus({ ok: report.ok, text: describeRun(report, lang) })
  }

  return createPortal(
    <div
      className="macro-editor-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="macro-editor" role="dialog" aria-modal="true" aria-label={labels.title}>
        <div className="macro-editor-head">
          <h2>{labels.title}</h2>
          <select
            className="macro-editor-select"
            aria-label={labels.title}
            value={currentId}
            onChange={(event) => {
              const entry = entries.find((candidate) => candidate.macro.id === event.target.value)
              if (entry) load(entry)
            }}
          >
            <option value="">{labels.newMacro}</option>
            {entries.map((entry) => (
              <option key={entry.macro.id} value={entry.macro.id}>
                {entry.macro.name}
                {entry.builtin ? ` (${labels.builtin})` : ''}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="macro-editor-btn"
            onClick={() => {
              setText(adapter.newMacroText ?? NEW_MACRO)
              setLoadedText(adapter.newMacroText ?? NEW_MACRO)
              setStatus(null)
            }}
          >
            {labels.newMacro}
          </button>
          <button type="button" className="macro-editor-btn" onClick={onClose}>
            {labels.close}
          </button>
        </div>

        <div className="macro-editor-body">
          <div className="macro-editor-code">
            <div className="macro-editor-gutter" ref={gutterRef} aria-hidden="true">
              {text.split('\n').map((_line, index) => (
                <span key={index}>{index + 1}</span>
              ))}
            </div>
            <textarea
              className="macro-editor-text"
              aria-label={labels.title}
              spellCheck={false}
              value={text}
              onChange={(event) => {
                setText(event.target.value)
                setStatus(null)
              }}
              onScroll={(event) => {
                if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop
              }}
            />
          </div>

          <aside className="macro-editor-side">
            <h3>{labels.capRef}</h3>
            <pre className="macro-editor-reference">{adapter.reference}</pre>
            {versions.length > 0 && (
              <>
                <h3>{labels.history}</h3>
                <ul className="macro-editor-versions">
                  {versions.map((version) => (
                    <li key={version.savedAt}>
                      <button
                        type="button"
                        className="macro-editor-link"
                        onClick={() => {
                          setText(version.text)
                          setStatus(null)
                        }}
                      >
                        {version.savedAt}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </aside>
        </div>

        <div className="macro-editor-foot">
          <button type="button" className="macro-editor-btn" onClick={() => void dryRun()}>
            {labels.dryRun}
          </button>
          <button
            type="button"
            className="macro-editor-btn primary"
            disabled={issues.length > 0}
            onClick={() => void save()}
          >
            {labels.save}
          </button>
          {current && !current.builtin && (
            <button
              type="button"
              className="macro-editor-btn danger"
              onClick={() => {
                void adapter.remove(current.macro.id).then(async (result) => {
                  if (!result.ok) {
                    setStatus({ ok: false, text: result.error ?? '' })
                    return
                  }
                  const list = await refresh()
                  const next = list.find((entry) => !entry.builtin) ?? list[0]
                  if (next) load(next)
                  setStatus({ ok: true, text: labels.deleted })
                })
              }}
            >
              {labels.remove}
            </button>
          )}
          <span
            className={`macro-editor-status${status && !status.ok ? ' error' : ''}`}
            role="status"
          >
            {issues.length > 0 ? issues.slice(0, 4).join(' · ') : status?.text}
            {dropWarning ? ` · ${labels.commented}: ${dropWarning}` : ''}
          </span>
          <span className="macro-editor-lines">
            {text.split('\n').length} {labels.lines}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function describeRun(report: MacroRunReport, lang: string): string {
  if (!report.ok) return report.stop?.message ?? 'failed'
  const steps = report.steps.filter((step) => !step.skipped).length
  return lang === 'zh' || lang === 'zh-TW' ? `通过：${steps} 步` : `OK: ${steps} step(s)`
}
