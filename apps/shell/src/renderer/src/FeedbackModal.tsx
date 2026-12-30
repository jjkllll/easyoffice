import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createI18n } from '@easyoffice/i18n'
import { useI18n } from './locale'
import { useModalFocus } from './use-modal-focus'
import { feedbackStrings } from '../../shared/feedback-strings'
import type { FeedbackContext, FeedbackKind, FeedbackTarget } from '../../shared/feedback-api'

const tFeedback = createI18n(feedbackStrings)

/** In-app problem report dialog (manual entry or a confirmed crash prompt). */
export function FeedbackModal({
  target,
  onClose,
}: {
  target: FeedbackTarget
  onClose: () => void
}) {
  const { lang } = useI18n()
  const f = (key: keyof typeof feedbackStrings.zh, params?: Record<string, string | number>) =>
    tFeedback(lang, key, params)
  const cardRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [context, setContext] = useState<FeedbackContext | null>(null)
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const titleId = useId()
  const crashes = target.crashes ?? []
  const isCrash = target.source === 'crash_review'
  const canSubmit = !submitting && (isCrash || message.trim().length > 0)

  useEffect(() => {
    let alive = true
    void window.aiOffice
      .getFeedbackContext?.()
      .then((ctx) => {
        if (alive) setContext(ctx)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const requestClose = () => {
    if (!submitting) onClose()
  }
  useModalFocus(cardRef, textareaRef, requestClose)

  const reportText = () => {
    const lines = [
      'EasyOffice',
      `${f('reportProblem')}`,
      context
        ? `${context.appVersion} · ${context.platform} ${context.arch} · ${context.osVersion} · ${context.uiLanguage}`
        : '',
      target.module ? `module: ${target.module}` : '',
      `${f('kindBug')}/${f('kindSuggestion')}: ${kind}`,
      message.trim() ? `${f('messageLabel')}: ${message.trim()}` : '',
      contact.trim() ? `${f('contactLabel')}: ${contact.trim()}` : '',
      ...crashes.map(
        (c) =>
          `crash: ${c.at} ${c.module ?? ''} ${c.reason}${c.exitCode !== undefined ? ' (' + c.exitCode + ')' : ''}`,
      ),
    ]
    return lines.filter(Boolean).join('\n')
  }

  const copyReport = () => {
    void navigator.clipboard.writeText(reportText()).then(() => setCopied(true))
  }

  const submit = () => {
    if (!canSubmit) return
    setSubmitting(true)
    setResult(null)
    void window.aiOffice
      .submitFeedback({
        source: target.source,
        kind,
        message: message.trim(),
        ...(contact.trim() ? { contact: contact.trim() } : {}),
        ...(target.module ? { module: target.module } : {}),
        ...(crashes.length ? { crashes } : {}),
      })
      .then((res) => setResult(res))
      .catch(() => setResult({ ok: false, message: f('unavailable') }))
      .finally(() => setSubmitting(false))
  }

  return createPortal(
    <div className="modal-overlay" onClick={requestClose}>
      <div
        ref={cardRef}
        className="modal feedback-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId}>{f('reportProblem')}</h3>
        <p className="feedback-intro">{f(isCrash ? 'introCrash' : 'intro')}</p>

        {result?.ok ? (
          <>
            <p className="feedback-sent" role="status">
              {f('sent')}
            </p>
            <div className="feedback-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>
                {f('close')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="feedback-field">
              <span className="feedback-label" id={`${titleId}-kind`}>
                {f('kindBug')} / {f('kindSuggestion')}
              </span>
              <div className="feedback-kinds" role="group" aria-labelledby={`${titleId}-kind`}>
                <button
                  type="button"
                  className={`feedback-kind${kind === 'bug' ? ' is-on' : ''}`}
                  aria-pressed={kind === 'bug'}
                  onClick={() => setKind('bug')}
                >
                  {f('kindBug')}
                </button>
                <button
                  type="button"
                  className={`feedback-kind${kind === 'suggestion' ? ' is-on' : ''}`}
                  aria-pressed={kind === 'suggestion'}
                  onClick={() => setKind('suggestion')}
                >
                  {f('kindSuggestion')}
                </button>
              </div>
            </div>

            <div className="feedback-field">
              <label className="feedback-label" htmlFor={`${titleId}-message`}>
                {f('messageLabel')}
              </label>
              <textarea
                ref={textareaRef}
                id={`${titleId}-message`}
                className="feedback-textarea"
                rows={5}
                maxLength={4000}
                value={message}
                placeholder={f('placeholder')}
                aria-required={!isCrash}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>

            <div className="feedback-field">
              <label className="feedback-label" htmlFor={`${titleId}-contact`}>
                {f('contactLabel')}
              </label>
              <input
                id={`${titleId}-contact`}
                className="feedback-input"
                type="text"
                maxLength={200}
                value={contact}
                onChange={(e) => setContact(e.target.value)}
              />
            </div>

            <div className="feedback-context">
              <div className="feedback-context-title">{f('attached')}</div>
              {context && (
                <div>
                  EasyOffice {context.appVersion} · {context.platform} {context.arch} ·{' '}
                  {context.osVersion} · {context.uiLanguage}
                  {target.module ? ` · ${target.module}` : ''}
                </div>
              )}
              {crashes.length > 0 && (
                <>
                  <div>{f('crashCount', { n: crashes.length })}</div>
                  <ul className="feedback-context-list">
                    {crashes.map((c, i) => (
                      <li key={`${c.at}-${i}`}>
                        {c.module ?? 'app'} · {c.reason}
                        {c.exitCode !== undefined ? ` (${c.exitCode})` : ''}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div>{f('privacyNote')}</div>
            </div>

            {result && !result.ok && (
              <div className="feedback-error" role="alert">
                {f('failed', { msg: result.message || '—' })}
              </div>
            )}

            <div className="feedback-actions">
              <button type="button" className="btn btn-secondary" onClick={copyReport}>
                {copied ? f('copied') : f('copyReport')}
              </button>
              <button type="button" className="btn btn-secondary" onClick={requestClose}>
                {f('close')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canSubmit}
                onClick={submit}
              >
                {submitting ? f('submitting') : f('submit')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
