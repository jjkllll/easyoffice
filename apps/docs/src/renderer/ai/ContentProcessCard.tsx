import React, { useState } from 'react'
import type {
  ContentProcessAction,
  ContentProcessOptions,
  ContentProcessOutcome,
  ContentProcessScopeKind,
  ContentTaskStatus,
} from './content-process'

export interface ContentTaskView {
  readonly id: number
  readonly action: ContentProcessAction
  readonly options: ContentProcessOptions
  readonly scopeKind: ContentProcessScopeKind | null
  readonly status: ContentTaskStatus
  readonly result?: ContentProcessOutcome
  readonly error?: string
  readonly appliedCount?: number
}

const ZH = {
  title: '内容处理',
  actions: {
    'extract-answers': '提取答案',
    'fill-answers': '填写答案',
    'remove-answers': '去掉答案',
  } as Record<ContentProcessAction, string>,
  scopeSelection: '当前选区',
  scopeDocument: '整份文档',
  needsScope: '还没有确定处理范围。请选择要处理的文档范围。',
  processWhole: '处理整份文档',
  processSelection: '处理当前选区',
  processing: '正在处理… 只使用选定范围的内容，不发送对话历史和完整提示词。',
  cancel: '取消',
  close: '关闭',
  retry: '重试',
  copy: '复制答案',
  copied: '已复制',
  applyFill: '应用填写',
  applyRemove: '应用修改',
  undo: '撤销',
  applied: (n: number) => `已应用 ${n} 处修改`, 
  undone: '已撤销修改',
  cancelled: '已取消内容处理',
  stale: '文档在处理期间发生了变化。请重新处理后再应用。',
  failed: '内容处理失败',
  emptyScope: '当前范围内没有可处理的内容。',
  tooLong: '内容范围过大，请先缩小选区后再处理。',
  answersHeading: (n: number) => `提取答案（${n} 项）`,
  fillsHeading: (n: number) => `填写预览（${n} 处）`,
  removeHeading: (n: number) => `修改预览（将删除 ${n} 处）`,
  lowConfidence: '低置信度',
  warnings: '提示',
  answerNumber: '题号',
  answerText: '答案',
}

const ZH_TW = {
  ...ZH,
  title: '內容處理',
  actions: {
    'extract-answers': '提取答案',
    'fill-answers': '填寫答案',
    'remove-answers': '去掉答案',
  } as Record<ContentProcessAction, string>,
  processWhole: '處理整份文件',
  processSelection: '處理目前選取範圍',
  processing: '正在處理… 只使用選定範圍的內容，不傳送對話歷史和完整提示詞。',
  applyFill: '套用填寫',
  applyRemove: '套用修改',
  stale: '文件在處理期間發生了變化。請重新處理後再套用。',
}

const EN: typeof ZH = {
  title: 'Content processing',
  actions: {
    'extract-answers': 'Extract answers',
    'fill-answers': 'Fill answers',
    'remove-answers': 'Remove answers',
  },
  scopeSelection: 'Current selection',
  scopeDocument: 'Whole document',
  needsScope: 'No scope has been chosen yet. Choose what this task should process.',
  processWhole: 'Process whole document',
  processSelection: 'Process selection',
  processing: 'Processing… only the chosen scope is sent; no chat history or full prompt is included.',
  cancel: 'Cancel',
  close: 'Close',
  retry: 'Retry',
  copy: 'Copy answers',
  copied: 'Copied',
  applyFill: 'Apply fills',
  applyRemove: 'Apply changes',
  undo: 'Undo',
  applied: (n: number) => `Applied ${n} change${n === 1 ? '' : 's'}`, 
  undone: 'Changes undone',
  cancelled: 'Content processing cancelled',
  stale: 'The document changed while this task was running. Re-run it before applying.',
  failed: 'Content processing failed',
  emptyScope: 'There is no content to process in this scope.',
  tooLong: 'This scope is too large. Narrow the selection and try again.',
  answersHeading: (n: number) => `Extracted answers (${n})`,
  fillsHeading: (n: number) => `Fill preview (${n})`,
  removeHeading: (n: number) => `Change preview (${n} to remove)`,
  lowConfidence: 'low confidence',
  warnings: 'Notes',
  answerNumber: 'Question',
  answerText: 'Answer',
}

export function contentProcessLabels(lang: string): typeof ZH {
  if (lang === 'zh') return ZH
  if (lang === 'zh-TW') return ZH_TW
  return EN
}

export function contentActionLabel(action: ContentProcessAction, lang: string): string {
  return contentProcessLabels(lang).actions[action]
}

function scopeLabel(task: ContentTaskView, labels: typeof ZH): string {
  if (task.scopeKind === 'selection') return labels.scopeSelection
  if (task.scopeKind === 'document') return labels.scopeDocument
  return ''
}

export function ContentProcessCard({
  task,
  lang,
  hasSelection,
  stale,
  busy,
  onProcessWhole,
  onProcessSelection,
  onApply,
  onUndo,
  onRetry,
  onCancel,
  onDismiss,
}: {
  readonly task: ContentTaskView | null
  readonly lang: string
  readonly hasSelection: boolean
  readonly stale: boolean
  readonly busy: boolean
  readonly onProcessWhole: () => void
  readonly onProcessSelection: () => void
  readonly onApply: () => void
  readonly onUndo: () => void
  readonly onRetry: () => void
  readonly onCancel: () => void
  readonly onDismiss: () => void
}): React.JSX.Element | null {
  const [copied, setCopied] = useState(false)
  if (!task) return null
  const labels = contentProcessLabels(lang)
  const actionLabel = labels.actions[task.action]
  const result = task.result
  const scope = scopeLabel(task, labels)
  const remainingWarnings = result?.warnings ?? []
  const copyAnswers = () => {
    const text = (result?.answers ?? [])
      .map((entry) => `${entry.number}. ${entry.answer}`)
      .join('\n')
    if (!text) return
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }
  const foot = (children: React.ReactNode) => <div className="ai-queue-foot">{children}</div>
  const warnings = remainingWarnings.length > 0 && (
    <div className="ai-content-warnings">
      <div className="ai-content-warning-title">{labels.warnings}</div>
      {remainingWarnings.map((warning, index) => (
        <div key={index} className="ai-content-warning">
          {warning}
        </div>
      ))}
    </div>
  )
  return (
    <div className="ai-queue ai-content-process" data-status={task.status}>
      <div className="ai-queue-head">
        <span className="ai-queue-title">{labels.title}</span>
        <span className="ai-queue-count">
          {actionLabel}
          {scope ? ` · ${scope}` : ''}
        </span>
      </div>
      {task.status === 'needs-scope' && (
        <>
          <div className="ai-queue-hint">{labels.needsScope}</div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.cancel}
              </button>
              {hasSelection && (
                <button type="button" className="ai-queue-discard" disabled={busy} onClick={onProcessSelection}>
                  {labels.processSelection}
                </button>
              )}
              <button type="button" className="ai-queue-send" disabled={busy} onClick={onProcessWhole}>
                {labels.processWhole}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'processing' && (
        <>
          <div className="ai-queue-hint">{labels.processing}</div>
          {foot(
            <button type="button" className="ai-queue-discard" onClick={onCancel}>
              {labels.cancel}
            </button>,
          )}
        </>
      )}
      {task.status === 'error' && (
        <>
          <div className="ai-queue-hint">{task.error || labels.failed}</div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.close}
              </button>
              <button type="button" className="ai-queue-send" disabled={busy} onClick={onRetry}>
                {labels.retry}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'cancelled' && (
        <>
          <div className="ai-queue-hint">{labels.cancelled}</div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.close}
              </button>
              <button type="button" className="ai-queue-send" disabled={busy} onClick={onRetry}>
                {labels.retry}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'review' && task.action === 'extract-answers' && result?.answers && (
        <>
          <div className="ai-queue-hint">{labels.answersHeading(result.answers.length)}</div>
          <ul className="ai-content-answer-list">
            {result.answers.map((entry, index) => (
              <li key={index} className="ai-content-answer-row">
                <span className="ai-content-answer-no">{entry.number}</span>
                <span className="ai-content-answer-value" dir="auto">
                  {entry.answer}
                </span>
              </li>
            ))}
          </ul>
          {warnings}
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.close}
              </button>
              <button type="button" className="ai-queue-send" onClick={copyAnswers}>
                {copied ? labels.copied : labels.copy}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'review' && task.action === 'fill-answers' && result?.fills && (
        <>
          <div className="ai-queue-hint">{labels.fillsHeading(result.fills.length)}</div>
          <ul className="ai-content-answer-list">
            {result.fills.map((entry) => (
              <li key={entry.blankId} className="ai-content-answer-row">
                <span className="ai-content-answer-value">
                  <span className="ai-content-answer-context">{entry.context}</span>
                  <span className="ai-content-answer-fill"> → {entry.answer}</span>
                  {entry.confidence !== undefined && entry.confidence < 0.6 && (
                    <span className="ai-content-low-confidence">{labels.lowConfidence}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {warnings}
          <div className="ai-queue-hint">
            {stale ? labels.stale : labels.applyFill}
          </div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.close}
              </button>
              <button
                type="button"
                className="ai-queue-send"
                disabled={busy || stale}
                onClick={onApply}
              >
                {labels.applyFill}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'review' && task.action === 'remove-answers' && result?.edits && (
        <>
          <div className="ai-queue-hint">{labels.removeHeading(result.edits.length)}</div>
          <ul className="ai-content-answer-list">
            {result.edits.map((edit, index) => (
              <li key={index} className="ai-content-answer-row">
                <span className="ai-content-answer-value" dir="auto">
                  {edit.preview}
                </span>
              </li>
            ))}
          </ul>
          {warnings}
          <div className="ai-queue-hint">{stale ? labels.stale : labels.applyRemove}</div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" onClick={onDismiss}>
                {labels.close}
              </button>
              <button
                type="button"
                className="ai-queue-send"
                disabled={busy || stale}
                onClick={onApply}
              >
                {labels.applyRemove}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'applied' && (
        <>
          <div className="ai-queue-hint">{labels.applied(task.appliedCount ?? 0)}</div>
          {foot(
            <>
              <button type="button" className="ai-queue-discard" disabled={busy} onClick={onUndo}>
                {labels.undo}
              </button>
              <button type="button" className="ai-queue-send" onClick={onDismiss}>
                {labels.close}
              </button>
            </>,
          )}
        </>
      )}
      {task.status === 'undone' && (
        <>
          <div className="ai-queue-hint">{labels.undone}</div>
          {foot(
            <button type="button" className="ai-queue-send" onClick={onDismiss}>
              {labels.close}
            </button>,
          )}
        </>
      )}
    </div>
  )
}
